"""A workout that was told to an agent: it says so, the phone cannot change that, and its made-up
set times teach nothing."""

from datetime import timedelta
from typing import Any
from uuid import UUID

import httpx2
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.workouts.models import WorkoutSession
from gymtracker.workouts.sync import SyncIn
from gymtracker.workouts.sync import sync as store
from test_finish import ratios
from workouts_support import (
    MONDAY,
    SYNC,
    create_plan,
    log_session,
    plan_document,
    session_payload,
    set_payload,
    squat_sets,
    sync,
)

AGENT = "Helper"


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


async def dictated(
    http: httpx2.AsyncClient, session: dict[str, Any], sets: list[dict[str, Any]]
) -> None:
    person = UUID((await http.get("/api/v1/auth/me")).json()["id"])
    async with user_db(person) as db:
        body = SyncIn.model_validate({"sessions": [session], "sets": sets})
        result = await store(db, person, body, MONDAY, dictated_to=AGENT)
        assert result.rejected == []


def with_times(plan: dict[str, Any], week: int = 0) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """A session of the plan whose times would teach a pace."""
    at = MONDAY - timedelta(weeks=week)
    session = session_payload(plan, started_at=at)
    return session, squat_sets(session["id"], at, [("60", 8)] * 3)


async def marks_of(http: httpx2.AsyncClient, session_id: str) -> tuple[Any, Any]:
    detail = (await http.get(f"/api/v1/sessions/{session_id}")).json()
    return detail["logged_by"], detail["times_known"]


async def test_who_logged_it_is_in_the_answers_and_the_download(ada: httpx2.AsyncClient) -> None:
    plan = await create_plan(ada, plan_document())
    session, sets = with_times(plan)
    await dictated(ada, session, sets)
    in_app = await log_session(ada, plan, MONDAY - timedelta(days=1), [("60", 8)])

    assert await marks_of(ada, session["id"]) == (AGENT, False)
    assert await marks_of(ada, in_app) == (None, True)
    listed = (await ada.get("/api/v1/sessions")).json()
    assert [(s["logged_by"], s["times_known"]) for s in listed] == [(AGENT, False), (None, True)]
    exported = (await ada.post("/api/v1/me/export")).json()["sessions"]
    assert [(s["logged_by"], s["times_known"]) for s in exported] == [(None, True), (AGENT, False)]


@pytest.mark.parametrize("field", [{"logged_by": "Me"}, {"times_known": False}])
async def test_the_phone_cannot_say_who_logged_it(
    ada: httpx2.AsyncClient, field: dict[str, Any]
) -> None:
    session, _ = with_times(await create_plan(ada, plan_document()))

    refused = await ada.post(SYNC, json={"sessions": [session | field], "sets": []})

    assert refused.status_code == 422
    assert (await ada.get("/api/v1/sessions")).json() == []


async def test_a_correction_on_the_phone_leaves_the_marks(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    """Also reopening and finishing it again there: the times of its sets are still made up."""
    session, sets = with_times(await create_plan(ada, plan_document()))
    await dictated(ada, session, sets)
    later = (MONDAY + timedelta(hours=3)).isoformat()
    again = (MONDAY + timedelta(hours=4)).isoformat()

    corrected = sets[0] | {"reps": 5, "client_updated_at": later}
    opened = session | {
        "status": "active",
        "ended_at": None,
        "reopens": True,
        "client_updated_at": later,
    }
    for sent in (opened, session | {"workout_name": "Legs", "client_updated_at": again}):
        assert (await sync(ada, [sent], [corrected]))["rejected"] == []

    detail = (await ada.get(f"/api/v1/sessions/{session['id']}")).json()
    assert (detail["status"], detail["workout_name"]) == ("finished", "Legs")
    assert detail["sets"][0]["reps"] == 5
    assert await marks_of(ada, session["id"]) == (AGENT, False)
    assert await ratios(owner_engine) == []


async def test_dictating_never_marks_a_workout_that_is_there(ada: httpx2.AsyncClient) -> None:
    """`log_workout` makes ids of its own. Should one ever be taken, the marks stay as they were."""
    session, sets = with_times(await create_plan(ada, plan_document()))
    await sync(ada, [session], sets)

    later = {"client_updated_at": (MONDAY + timedelta(hours=3)).isoformat()}
    await dictated(ada, session | later, [])

    assert await marks_of(ada, session["id"]) == (None, True)


async def test_made_up_times_teach_no_pace(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    before = plan["prediction"]
    for week in range(4):
        await dictated(ada, *with_times(plan, week))
    assert await ratios(owner_engine) == []
    assert (await ada.get(f"/api/v1/plans/{plan['id']}")).json()["prediction"] == before

    session, sets = with_times(plan, 5)  # the very same times, from the phone
    await sync(ada, [session], sets)
    assert len(await ratios(owner_engine)) == 1
    person = UUID((await ada.get("/api/v1/auth/me")).json()["id"])
    async with user_db(person) as db:
        learned = await db.scalars(
            select(WorkoutSession.logged_by).where(WorkoutSession.pace_learned)
        )
        assert learned.all() == [None]


async def test_made_up_times_are_not_in_the_time_view(ada: httpx2.AsyncClient) -> None:
    """Neither its length, nor the gaps between its sets, nor its sections."""
    plan = await create_plan(ada, plan_document())
    await sync(ada, *([part] if isinstance(part, dict) else part for part in with_times(plan, 5)))
    url = "/api/v1/progress/time?period=all"
    before = (await ada.get(url)).json()
    assert before["total"] == 1

    for week in range(4):
        await dictated(ada, *with_times(plan, week))

    assert (await ada.get(url)).json() == before


@pytest.mark.parametrize("known_length", [True, False])
async def test_the_summary_makes_up_no_length(ada: httpx2.AsyncClient, known_length: bool) -> None:
    session, _ = with_times(await create_plan(ada, plan_document()))
    sets = [set_payload(session["id"], started_at=MONDAY, seconds=600)]
    await dictated(ada, session if known_length else session | {"ended_at": None}, sets)

    summary = (await ada.get(f"/api/v1/sessions/{session['id']}/summary")).json()

    assert summary["duration_s"] == (3600 if known_length else 0)
