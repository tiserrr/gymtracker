"""Helpers shared by the workout tests: an invented plan, and building sync payloads.

Everything here is invented test data. Times are fixed so every test is deterministic.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
from sqlalchemy import event, insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from gymtracker.db import engine as db_engine
from gymtracker.exercises.models import Exercise
from gymtracker.workouts.models import PerformedSet, WorkoutSession

PLANS = "/api/v1/plans"
SYNC = "/api/v1/sync"
PREPARE = "/api/v1/workouts/prepare"

SQUAT = "barbell_squat"
ROW = "one-arm_dumbbell_row"
PLANK = "plank"


def reps_set(
    set_id: str, low: int, high: int, kg: str | None = None, **extra: Any
) -> dict[str, Any]:
    prescription: dict[str, Any] = {
        "id": set_id,
        "target": {"kind": "reps", "min": low, "max": high},
        "rest_s": 120,
        **extra,
    }
    if kg is not None:
        prescription["weight_kg"] = kg
    return prescription


def plan_document(**overrides: Any) -> dict[str, Any]:
    """Three workouts on Monday, Wednesday and Friday. Day A starts with a squat at 60 kg."""
    document: dict[str, Any] = {
        "name": "Test plan",
        "schedule": "weekdays",
        "workouts": [
            {
                "id": "day-a",
                "name": "Day A",
                "weekday": 0,
                "sections": [
                    {
                        "id": "a-main",
                        "name": "Main",
                        "items": [
                            {
                                "type": "exercise",
                                "id": "a-squat",
                                "exercise": SQUAT,
                                "warmup": {"enabled": True},
                                "sets": [reps_set(f"a-squat-{n}", 6, 8, "60") for n in range(3)],
                            },
                            {
                                "type": "exercise",
                                "id": "a-row",
                                "exercise": ROW,
                                "sets": [
                                    reps_set(f"a-row-{n}", 10, 12, "20", side="each")
                                    for n in range(2)
                                ],
                            },
                        ],
                    }
                ],
            },
            {
                "id": "day-b",
                "name": "Day B",
                "weekday": 2,
                "sections": [
                    {
                        "id": "b-main",
                        "items": [
                            {
                                "type": "exercise",
                                "id": "b-plank",
                                "exercise": PLANK,
                                "warmup": {"enabled": True},  # nothing to scale: no warm-ups
                                "sets": [
                                    {
                                        "id": "b-plank-0",
                                        "target": {"kind": "time", "min_s": 30, "max_s": 40},
                                    }
                                ],
                            },
                            {
                                "type": "exercise",
                                "id": "b-squat",
                                "exercise": SQUAT,
                                "warmup": {"enabled": True},
                                "sets": [reps_set("b-squat-0", 8, 10)],  # no planned weight
                            },
                        ],
                    }
                ],
            },
            {
                "id": "day-c",
                "name": "Day C",
                "weekday": 4,
                "sections": [
                    {
                        "id": "c-main",
                        "items": [
                            {
                                "type": "exercise",
                                "id": "c-row",
                                "exercise": ROW,
                                "sets": [reps_set("c-row-0", 10, 12, "20")],
                            }
                        ],
                    }
                ],
            },
        ],
    }
    document.update(overrides)
    return document


async def create_plan(http: httpx2.AsyncClient, document: dict[str, Any]) -> dict[str, Any]:
    response = await http.post(PLANS, json={"document": document})
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def activate(http: httpx2.AsyncClient, plan_id: str) -> None:
    response = await http.post(f"{PLANS}/{plan_id}/activate")
    assert response.status_code == 200, response.text


async def prepare(http: httpx2.AsyncClient, plan_id: str, workout_id: str) -> dict[str, Any]:
    response = await http.post(PREPARE, json={"plan_id": plan_id, "workout_id": workout_id})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def iso(moment: datetime) -> str:
    return moment.isoformat()


def session_payload(
    plan: dict[str, Any],
    workout_index: int = 0,
    *,
    started_at: datetime,
    status: str = "finished",
    session_id: str | None = None,
    updated_at: datetime | None = None,
    duration: timedelta = timedelta(hours=1),
) -> dict[str, Any]:
    """A session of one of the plan's workouts, snapshot taken from the plan as it is now."""
    workout = plan["document"]["workouts"][workout_index]
    ended = started_at + duration if status == "finished" else None
    return {
        "id": session_id or str(uuid4()),
        "plan_id": plan["id"],
        "plan_revision_id": plan["revision_id"],
        "workout_id": workout["id"],
        "workout_name": workout["name"],
        "snapshot": workout,
        "status": status,
        "started_at": iso(started_at),
        "ended_at": iso(ended) if ended else None,
        "predicted_s": plan["prediction"]["workouts"][workout["id"]]["total_s"],
        "client_updated_at": iso(updated_at or ended or started_at),
    }


def set_payload(
    session_id: str,
    *,
    item_id: str = "a-squat",
    slug: str = SQUAT,
    index: int = 0,
    kg: str | None = "60",
    reps: int | None = 8,
    kind: str = "working",
    started_at: datetime,
    seconds: int = 30,
    set_id: str | None = None,
    updated_at: datetime | None = None,
    **extra: Any,
) -> dict[str, Any]:
    completed = started_at + timedelta(seconds=seconds)
    return {
        "id": set_id or str(uuid4()),
        "session_id": session_id,
        "item_id": item_id,
        "section_id": "a-main",
        "exercise_slug": slug,
        "set_index": index,
        "kind": kind,
        "side": None,
        "weight_kg": kg,
        "reps": reps,
        "started_at": iso(started_at),
        "completed_at": iso(completed),
        "client_updated_at": iso(updated_at or completed),
        **extra,
    }


def squat_sets(
    session_id: str, started_at: datetime, weights_and_reps: list[tuple[str, int]]
) -> list[dict[str, Any]]:
    """Working squat sets, one every three minutes from `started_at`."""
    return [
        set_payload(
            session_id,
            index=n,
            kg=kg,
            reps=reps,
            started_at=started_at + timedelta(minutes=3 * n),
        )
        for n, (kg, reps) in enumerate(weights_and_reps)
    ]


async def sync(
    http: httpx2.AsyncClient,
    sessions: list[dict[str, Any]] | None = None,
    sets: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    response = await http.post(SYNC, json={"sessions": sessions or [], "sets": sets or []})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def log_session(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    started_at: datetime,
    weights_and_reps: list[tuple[str, int]],
    *,
    status: str = "finished",
) -> str:
    """Sync one Day A session with these working squat sets; returns its id."""
    session = session_payload(plan, started_at=started_at, status=status)
    sets = squat_sets(session["id"], started_at + timedelta(minutes=5), weights_and_reps)
    result = await sync(http, [session], sets)
    assert result["rejected"] == [], result
    return str(session["id"])


MONDAY = datetime(2026, 12, 7, 18, 0, tzinfo=UTC)


@contextmanager
def counted_queries() -> Iterator[list[str]]:
    """The SQL statements the app's engine runs inside the block, in order."""
    assert db_engine._engine is not None
    sync_engine = db_engine._engine.sync_engine
    statements: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(sync_engine, "before_cursor_execute", record)


# --- A long history, inserted in bulk -------------------------------------------------------

LAST_MONDAY = datetime(2026, 11, 30, 18, 0, tzinfo=UTC)


async def library(owner_engine: AsyncEngine) -> list[str]:
    """40 exercises of the library, the plan's squat and row first."""
    async with owner_engine.connect() as conn:
        found = await conn.scalars(
            select(Exercise.slug)
            .where(Exercise.slug.not_in([SQUAT, ROW]))
            # Weighted ones first: they have the plates to work out.
            .order_by(Exercise.measure != "weight_reps", Exercise.slug)
            .limit(38)
        )
        slugs = [SQUAT, ROW, *found]
    assert len(slugs) == 40
    return slugs


async def history(owner_engine: AsyncEngine, user_id: UUID, weeks: int, slugs: list[str]) -> None:
    """Mondays, Wednesdays and Fridays up to last week: eight exercises of three sets, taken
    in turn from `slugs`, each a little heavier over time."""
    sessions, sets = [], []
    for number in range(weeks * 3):
        week, weekday = divmod(number, 3)
        at = LAST_MONDAY - timedelta(weeks=weeks - 1 - week) + timedelta(days=2 * weekday)
        session_id = uuid4()
        sessions.append(
            {
                "id": session_id,
                "user_id": user_id,
                "workout_id": f"day-{'abc'[weekday]}",
                "workout_name": f"Day {'ABC'[weekday]}",
                "snapshot": {"sections": [{"id": "main", "name": "Main"}]},
                "status": "finished",
                "started_at": at,
                "ended_at": at + timedelta(hours=1),
                "predicted_s": 3600,
                "client_updated_at": at,
                "server_updated_at": at,
            }
        )
        for n in range(24):
            item = (number * 8 + n // 3) % len(slugs)
            started = at + timedelta(minutes=2 * n)
            sets.append(
                {
                    "id": uuid4(),
                    "user_id": user_id,
                    "session_id": session_id,
                    "item_id": f"item-{item}",
                    "section_id": "main",
                    "exercise_slug": slugs[item],
                    "set_index": n % 3,
                    "kind": "working",
                    "weight_kg": 20 + 5 * (number // 30),
                    "reps": 6 + n % 3,
                    "started_at": started,
                    "completed_at": started + timedelta(seconds=40),
                    "client_updated_at": started,
                }
            )
    async with owner_engine.begin() as conn:
        await conn.execute(insert(WorkoutSession), sessions)
        await conn.execute(insert(PerformedSet), sets)
        await conn.execute(text("ANALYZE workout_sessions, performed_sets"))
