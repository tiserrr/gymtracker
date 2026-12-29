"""Logging a workout the person told their agent: one new finished workout, once, on their own day,
that counts like any other but for its made-up times, and never touches one that is there."""

import asyncio
import json
import logging
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine
from test_tools_read import (
    ORDER,
    followed,
    own_exercise,
    plain,
    read,
    refused,
    set_zone,
    strings,
    user_id,
    weekly,
    wire,
)

from conftest import ConnectAgent as Connect
from conftest import FakeClock, SignedInClient
from gymtracker.db.engine import system_db, user_db
from gymtracker.mcp_server import tools_log
from gymtracker.mcp_server.activity import AgentActivity
from gymtracker.mcp_server.tools_plan import may_change
from gymtracker.oauth.models import OAuthClient
from gymtracker.plans.document import Workout
from gymtracker.workouts.models import PerformedSet, WorkoutSession
from gymtracker.workouts.sync import Rejected
from gymtracker.workouts.sync import sync as sync_phone
from test_finish import ratios
from workouts_support import (
    MONDAY,
    PLANK,
    ROW,
    SQUAT,
    activate,
    create_plan,
    log_session,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

WHY = "You told me about Monday"
DAY = "2026-12-07"  # the Monday of the week the clock is in; today is Thursday the 10th


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.fixture
async def ben(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ben@example.org")


def squats(kg: float = 60, reps: int = 8, count: int = 3) -> dict[str, Any]:
    return {"slug": SQUAT, "sets": [{"kg": kg, "reps": reps}] * count}


def told(**changes: Any) -> dict[str, Any]:
    """The arguments of one workout. A value of None leaves that one out."""
    arguments = {"date": DAY, "workout_name": "Legs", "items": [squats()], "reason": WHY}
    return {name: value for name, value in (arguments | changes).items() if value is not None}


async def log(agent: Any, **changes: Any) -> dict[str, Any]:
    answer = await read(agent, "log_workout", **told(**changes))
    assert answer["logged"] is True, answer
    return answer


async def sessions_of(http: httpx2.AsyncClient) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = (await http.get("/api/v1/sessions?limit=100")).json()
    return found


async def detail_of(http: httpx2.AsyncClient, session_id: str) -> dict[str, Any]:
    answer = await http.get(f"/api/v1/sessions/{session_id}")
    assert answer.status_code == 200, answer.text
    detail: dict[str, Any] = answer.json()
    return detail


async def stored(http: httpx2.AsyncClient) -> tuple[int, int]:
    async with user_db(await user_id(http)) as db:
        return (
            await db.scalar(select(func.count()).select_from(WorkoutSession)) or 0,
            await db.scalar(select(func.count()).select_from(PerformedSet)) or 0,
        )


# --- What is stored -------------------------------------------------------------------------


async def test_a_workout_as_it_was_told(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    items = [
        {
            "slug": SQUAT,
            "sets": [
                {"kg": 40, "reps": 10, "warmup": True},
                {"kg": 62.5, "reps": 8, "note": "Easy"},
                {"kg": 62.5, "reps": 7},
            ],
        },
        {"slug": PLANK, "sets": [{"seconds": 40}]},
    ]

    answer = await log(agent, items=items, duration_min=50)

    [session] = await sessions_of(ada)
    detail = await detail_of(ada, session["id"])
    async with system_db() as db:
        name = (await db.scalars(select(OAuthClient.name))).one()
    assert answer == {
        "logged": True,
        "session_id": session["id"],
        "date": DAY,
        "weekday": "Monday",
        "workout_name": {"user_text": "Legs"},
        "sets": 4,
    }
    assert (detail["status"], detail["workout_name"]) == ("finished", "Legs")
    assert (detail["logged_by"], detail["times_known"]) == (name, False)
    assert (detail["plan_id"], detail["plan_revision_id"], detail["predicted_s"]) == (None,) * 3
    started, ended = (datetime.fromisoformat(detail[k]) for k in ("started_at", "ended_at"))
    assert ended - started == timedelta(minutes=50)
    fields = ("exercise_slug", "kind", "set_index", "weight_kg", "reps", "duration_s", "note")
    assert [tuple(s[f] for f in fields) for s in detail["sets"]] == [
        (SQUAT, "warmup", 0, "40.000", 10, None, None),
        (SQUAT, "working", 0, "62.500", 8, None, "Easy"),
        (SQUAT, "working", 1, "62.500", 7, None, None),
        (PLANK, "working", 0, None, None, 40, None),
    ]
    assert all(s["rest_taken_s"] is None for s in detail["sets"])
    # The snapshot is a workout like any other, and every set has its place in it.
    snapshot = Workout.model_validate(detail["snapshot"])
    places = {(section.id, item.id) for section in snapshot.sections for item in section.items}
    assert {(s["section_id"], s["item_id"]) for s in detail["sets"]} == places
    async with user_db(await user_id(ada)) as db:
        line = (await db.scalars(select(AgentActivity))).one()
    assert (line.tool, line.ok, str(line.session_id)) == ("log_workout", True, session["id"])


async def test_it_reads_back_as_it_was_told(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """In the same form. So what was read can be told again for another day."""
    agent = await connect(ada)
    sides = [{"kg": 20, "reps": r, "side": side} for r in (10, 9) for side in ("left", "right")]
    items = [squats(62.5), {"slug": ROW, "sets": sides}, {"slug": SQUAT, "sets": [{"reps": 5}]}]

    await log(agent, items=items)
    [workout] = (await read(agent, "get_workout_history"))["workouts"]
    again = [{"slug": e["slug"], "sets": e["sets"]} for e in workout["exercises"]]
    await log(agent, items=again, date="2026-12-08")

    assert plain(again) == items
    assert "duration_s" not in workout and "predicted_s" not in workout
    assert set(workout["logged_by"]) == {"user_text"}
    newest, _ = (await read(agent, "get_workout_history"))["workouts"]
    assert newest["exercises"] == workout["exercises"]


async def test_a_workout_of_the_app_has_no_agent(ada: httpx2.AsyncClient, connect: Connect) -> None:
    await log_session(ada, await followed(ada), MONDAY, [("60", 8)])

    [workout] = (await read(await connect(ada), "get_workout_history"))["workouts"]

    assert "logged_by" not in workout


@pytest.mark.parametrize(
    ("sides", "places"),
    [
        (["left", "right", "left", "right"], [0, 0, 1, 1]),
        (["left", "left", "right", "right"], [0, 1, 0, 1]),
        (["right", "left", "right"], [0, 0, 1]),
        ([None, "left", "right", None], [0, 1, 1, 2]),
        (["left", None, "right"], [0, 1, 0]),
    ],
)
async def test_two_sides_are_one_set(
    ada: httpx2.AsyncClient, connect: Connect, sides: list[str | None], places: list[int]
) -> None:
    sets = [{"kg": 20, "reps": 10} | ({"side": side} if side else {}) for side in sides]

    answer = await log(await connect(ada), items=[{"slug": ROW, "sets": sets}])

    detail = await detail_of(ada, answer["session_id"])
    assert [(s["side"], s["set_index"]) for s in detail["sets"]] == list(
        zip(sides, places, strict=True)
    )
    assert answer["sets"] == max(places) + 1
    totals = (await ada.get(f"/api/v1/sessions/{answer['session_id']}/summary")).json()["totals"]
    assert totals["sets"] == answer["sets"]


async def test_it_counts_in_today_the_wall_and_strength(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    answer = await log(agent, workout_name=None, plan_id=plan["id"], workout_id="day-a")

    today = (await ada.get("/api/v1/today")).json()
    wall = (await ada.get("/api/v1/progress/wall")).json()
    strength = (await ada.get("/api/v1/progress/strength")).json()
    lift = (await ada.get(f"/api/v1/progress/exercises/{SQUAT}")).json()
    prepared = await ada.post(
        "/api/v1/workouts/prepare", json={"plan_id": plan["id"], "workout_id": "day-a"}
    )
    assert today["done_sessions"] == [answer["session_id"]]
    [day_a] = [w for w in today["week"] if w["workout_id"] == "day-a"]
    assert (day_a["state"], day_a["done_on"]) == ("done", DAY)
    assert answer["session_id"] in json.dumps(wall)
    assert SQUAT in json.dumps(strength)
    assert lift["sessions"][0]["date"] == DAY
    assert prepared.json()["items"][0]["last"]["date"] == DAY
    detail = await detail_of(ada, answer["session_id"])
    assert (detail["workout_name"], detail["workout_id"]) == ("Day A", "day-a")
    assert (detail["plan_id"], detail["plan_revision_id"]) == (plan["id"], plan["revision_id"])


async def test_pace_and_time_are_untouched(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    plan = await followed(ada)
    await weekly(ada, plan, "60", "60")
    time_url = "/api/v1/progress/time?period=all"
    before = (await ada.get(time_url)).json(), await ratios(owner_engine)
    predicted = (await ada.get(f"/api/v1/plans/{plan['id']}")).json()["prediction"]
    agent = await connect(ada)

    for day in ("2026-12-08", "2026-12-09", "2026-12-10"):
        await log(agent, date=day, plan_id=plan["id"], workout_id="day-a", duration_min=90)

    assert ((await ada.get(time_url)).json(), await ratios(owner_engine)) == before
    assert (await ada.get(f"/api/v1/plans/{plan['id']}")).json()["prediction"] == predicted


async def test_the_length_is_shown_when_it_was_said(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    with_length = await log(agent, duration_min=45)
    without = await log(agent, date="2026-12-08")

    lengths = [
        (await ada.get(f"/api/v1/sessions/{a['session_id']}/summary")).json()["duration_s"]
        for a in (with_length, without)
    ]

    assert lengths == [2700, 0]
    newest, older = (await read(agent, "get_workout_history"))["workouts"]
    assert "duration_s" not in newest and older["duration_s"] == 2700


# --- Weights --------------------------------------------------------------------------------


async def test_a_person_who_uses_pounds(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """135 lb goes in as kilograms, like every weight of these tools, and is 135 lb in the app."""
    await set_zone(ada, "UTC", "lb")
    agent = await connect(ada)

    answer = await log(agent, items=[squats(135 * 0.45359237)])

    detail = await detail_of(ada, answer["session_id"])
    assert {s["weight_kg"] for s in detail["sets"]} == {"61.235"}
    progress = await read(agent, "get_exercise_progress", slug=SQUAT)
    assert progress["next_plate"]["unit"] == "lb" and progress["next_plate"]["now"] == 135
    assert progress["sessions"][0]["heaviest_kg"] == 61.235


async def test_the_description_says_which_unit(ada: httpx2.AsyncClient, connect: Connect) -> None:
    answer = await (await connect(ada)).send("tools/list")
    [tool] = [t for t in answer.json()["result"]["tools"] if t["name"] == "log_workout"]

    schema = tool["inputSchema"]["properties"]
    fields = schema["items"]["items"]["properties"]["sets"]["items"]["properties"]
    assert "0.45359237" in fields["kg"]["description"]
    assert fields["kg"]["anyOf"][0]["type"] == "number"
    assert "$ref" not in json.dumps(tool["inputSchema"])
    assert "second_that_day" in tool["description"] and "same" in tool["description"]
    assert set(tool["inputSchema"]["required"]) == {"date", "items", "reason"}


# --- Which day ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("zone", "now", "today", "tomorrow"),
    [
        # Tuesday 04:30 UTC is still Monday there.
        ("America/Los_Angeles", datetime(2026, 12, 8, 4, 30, tzinfo=UTC), DAY, "2026-12-08"),
        # Sunday 11:00 UTC is Monday already.
        ("Pacific/Kiritimati", datetime(2026, 12, 6, 11, 0, tzinfo=UTC), DAY, "2026-12-08"),
        # A few minutes into the day.
        ("UTC", datetime(2026, 12, 7, 0, 3, tzinfo=UTC), DAY, "2026-12-08"),
        ("UTC", datetime(2026, 12, 7, 23, 59, 59, tzinfo=UTC), DAY, "2026-12-08"),
    ],
)
async def test_the_day_is_the_persons_own(
    ada: httpx2.AsyncClient,
    connect: Connect,
    clock: FakeClock,
    zone: str,
    now: datetime,
    today: str,
    tomorrow: str,
) -> None:
    await set_zone(ada, zone)
    clock.current = now
    agent = await connect(ada)

    too_early = await refused(agent, "log_workout", **told(date=tomorrow))
    answer = await log(agent, date=today, duration_min=60)

    assert "future_date: " in too_early and today in too_early
    [workout] = (await read(agent, "get_workout_history"))["workouts"]
    assert (workout["date"], workout["weekday"]) == (today, "Monday")
    detail = await detail_of(ada, answer["session_id"])
    times = [detail["started_at"], *(s["completed_at"] for s in detail["sets"])]
    # Never later than now, so that nothing done after it comes before it.
    assert all(datetime.fromisoformat(moment) <= now for moment in times)


async def test_a_day_with_a_clock_change(ada: httpx2.AsyncClient, connect: Connect) -> None:
    await set_zone(ada, "America/Los_Angeles")
    agent = await connect(ada)

    for day in ("2026-03-08", "2026-11-01"):
        await log(agent, date=day)

    found = (await read(agent, "get_workout_history"))["workouts"]
    assert [w["date"] for w in found] == ["2026-11-01", "2026-03-08"]


async def test_at_most_a_year_back(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    year = date(2026, 12, 10) - timedelta(days=365)

    await log(agent, date=str(year))
    for day in (str(year - timedelta(days=1)), "0001-01-01"):
        assert "too_long_ago: " in await refused(agent, "log_workout", **told(date=day))
    assert "future_date: " in await refused(agent, "log_workout", **told(date="9999-12-31"))

    assert (await stored(ada))[0] == 1


# --- The same workout again -----------------------------------------------------------------


async def test_a_call_sent_again_does_nothing_more(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    first = await log(agent)
    before = await stored(ada)

    again = await read(agent, "log_workout", **told())

    assert again["logged"] is False and "session_id" not in again
    [there] = again["already_logged"]
    assert (there["session_id"], there["workout_name"]) == (
        first["session_id"],
        {"user_text": "Legs"},
    )
    assert set(there["logged_by"]) == {"user_text"} and "still_open" not in there
    assert "second_that_day" in again["next"]
    assert await stored(ada) == before
    async with user_db(await user_id(ada)) as db:
        lines = (await db.scalars(select(AgentActivity.session_id))).all()
    assert sorted(map(str, lines)) == sorted([first["session_id"], "None"])


async def test_two_identical_calls_at_the_same_moment(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)

    for day, more in ((DAY, {}), ("2026-12-08", {"second_that_day": True})):
        both = await asyncio.gather(
            *(read(agent, "log_workout", **told(date=day, **more)) for _ in range(2))
        )
        assert sorted(answer["logged"] for answer in both) == [False, True]

    assert (await stored(ada))[0] == 2


HELD = [{"slug": PLANK, "sets": [{"seconds": 40}]}]


@pytest.mark.parametrize(
    ("changes", "same"),
    [
        (
            {"workout_name": "  day   A ", "items": [{"slug": PLANK, "sets": [{"seconds": 9}]}]},
            True,
        ),
        ({"workout_name": "Evening"}, True),  # a squat in both
        ({"workout_name": "Core", "items": HELD}, False),
        ({"date": "2026-12-08", "workout_name": "Day A"}, False),
    ],
    ids=["name", "exercise", "nothing in common", "another day"],
)
async def test_what_counts_as_the_same_as_one_of_the_app(
    ada: httpx2.AsyncClient, connect: Connect, changes: dict[str, Any], same: bool
) -> None:
    in_app = await log_session(ada, await followed(ada), MONDAY, [("60", 8)])
    before = await detail_of(ada, in_app)

    answer = await read(await connect(ada), "log_workout", **told(**changes))

    assert answer["logged"] is not same
    if same:
        [there] = answer["already_logged"]
        assert there["session_id"] == in_app and "logged_by" not in there
    assert await detail_of(ada, in_app) == before


async def test_the_same_workout_of_the_plan_is_the_same(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """Whatever its name and its exercises were in the end."""
    plan = await followed(ada)
    in_app = await log_session(ada, plan, MONDAY, [("60", 8)])
    plank = [{"slug": PLANK, "sets": [{"seconds": 40}]}]
    agent = await connect(ada)

    of_plan = {"plan_id": plan["id"], "workout_id": "day-a", "items": plank}
    answer = await read(agent, "log_workout", **told(**of_plan, workout_name="Other"))
    other_day = await read(agent, "log_workout", **told(**of_plan | {"workout_id": "day-b"}))

    assert [w["session_id"] for w in answer["already_logged"]] == [in_app]
    assert other_day["logged"] is True


async def test_the_day_of_the_one_that_is_there_is_the_persons_own(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """Tuesday 04:00 UTC is Monday evening there."""
    await set_zone(ada, "America/Los_Angeles")
    await log_session(
        ada, await followed(ada), datetime(2026, 12, 8, 4, 0, tzinfo=UTC), [("60", 8)]
    )
    agent = await connect(ada)

    assert (await read(agent, "log_workout", **told()))["logged"] is False
    assert (await read(agent, "log_workout", **told(date="2026-12-08")))["logged"] is True


async def test_one_that_was_thrown_away_or_deleted_is_not_there(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    await log_session(ada, await followed(ada), MONDAY, [("60", 8)], status="abandoned")
    agent = await connect(ada)

    first = await log(agent)
    await ada.delete(f"/api/v1/sessions/{first['session_id']}")
    await log(agent)


async def test_a_second_workout_that_day(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """Only an exact repeat is held back then: the same name and the same sets."""
    agent = await connect(ada)
    first = await log(agent)

    second = await log(agent, second_that_day=True, items=[squats(65)])
    again = await read(agent, "log_workout", **told(second_that_day=True, items=[squats(65)]))
    repeats_first = await read(agent, "log_workout", **told(second_that_day=True))
    renamed = await log(agent, second_that_day=True, workout_name="Legs, evening")

    assert again["logged"] is False and repeats_first["logged"] is False
    assert [w["session_id"] for w in again["already_logged"]] == [second["session_id"]]
    assert [w["session_id"] for w in repeats_first["already_logged"]] == [first["session_id"]]
    assert "workout_name" in again["next"]
    # In the order they were told.
    found = [w["session_id"] for w in (await read(agent, "get_workout_history"))["workouts"]]
    assert found == [a["session_id"] for a in (renamed, second, first)]


async def test_a_rotation_goes_on_after_it(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """Told on the same day as one of the app, it is the later one."""
    plan = await create_plan(ada, plan_document(schedule="rotation"))
    await activate(ada, plan["id"])
    await log_session(ada, plan, MONDAY, [("60", 8)])
    plank = [{"slug": PLANK, "sets": [{"seconds": 40}]}]

    await log(await connect(ada), items=plank, plan_id=plan["id"], workout_id="day-b")

    today = (await ada.get("/api/v1/today")).json()
    assert [w["workout_id"] for w in today["workouts"]] == ["day-c"]


@pytest.mark.parametrize("lengths", [(None, 45), (45, 60), (60, None)])
async def test_two_told_on_one_morning_stay_in_order(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock, lengths: tuple[int | None, ...]
) -> None:
    """The second is the later one, though it cannot have started that long before now."""
    plan = await create_plan(ada, plan_document(schedule="rotation"))
    await activate(ada, plan["id"])
    clock.current = datetime(2026, 12, 7, 10, 0, tzinfo=UTC)
    agent = await connect(ada)
    parts = (("day-a", [squats()]), ("day-b", HELD))

    for (workout_id, items), minutes in zip(parts, lengths, strict=True):
        of_plan = {"plan_id": plan["id"], "workout_id": workout_id}
        await log(agent, items=items, duration_min=minutes, workout_name=None, **of_plan)
        clock.advance(seconds=30)

    today = (await ada.get("/api/v1/today")).json()
    assert [w["workout_id"] for w in today["workouts"]] == ["day-c"]


async def test_a_long_one_told_after_one_of_the_app(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    """That one has a real time, so two hours that are over by now did start before it."""
    clock.current = datetime(2026, 12, 7, 19, 30, tzinfo=UTC)
    in_app = await log_session(ada, await followed(ada), MONDAY, [("60", 8)])

    answer = await log(await connect(ada), workout_name="Core", items=HELD, duration_min=120)

    found = [session["id"] for session in await sessions_of(ada)]
    assert found == [in_app, answer["session_id"]]


# --- What is there stays as it is -------------------------------------------------------------


async def test_a_workout_open_on_the_phone_is_left_alone(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    now = datetime(2026, 12, 10, 11, 0, tzinfo=UTC)
    session = session_payload(plan, started_at=now, status="active")
    one = set_payload(session["id"], started_at=now)
    await sync(ada, [session], [one])
    before = await detail_of(ada, session["id"])
    agent = await connect(ada)

    same = await read(agent, "log_workout", **told(date="2026-12-10"))
    await log(agent, date="2026-12-10", second_that_day=True)

    [there] = same["already_logged"]
    assert (there["session_id"], there["still_open"]) == (session["id"], True)
    assert await detail_of(ada, session["id"]) == before
    assert (await ada.get("/api/v1/today")).json()["active_session_id"] == session["id"]
    two = set_payload(session["id"], index=1, started_at=now + timedelta(minutes=3))
    finished = session_payload(plan, started_at=now, session_id=session["id"])
    assert (await sync(ada, [finished], [two]))["rejected"] == []
    assert len((await detail_of(ada, session["id"]))["sets"]) == 2


async def test_nothing_that_was_there_changes(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    ids = [await log_session(ada, plan, MONDAY - timedelta(days=d), [("60", 8)]) for d in range(3)]
    before = [await detail_of(ada, session_id) for session_id in ids]
    in_app = (await ada.get(f"/api/v1/plans/{plan['id']}/revisions")).json()

    await log(await connect(ada), plan_id=plan["id"], workout_id="day-a", second_that_day=True)

    assert [await detail_of(ada, session_id) for session_id in ids] == before
    assert (await ada.get(f"/api/v1/plans/{plan['id']}/revisions")).json() == in_app


async def test_a_failure_while_answering_keeps_nothing(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = await connect(ada)

    def broken(**_: Any) -> None:
        raise RuntimeError("no answer")

    monkeypatch.setattr(tools_log, "WorkoutLogged", broken)
    message = await refused(agent, "log_workout", **told())

    assert "internal_error: " in message
    assert await stored(ada) == (0, 0)
    async with user_db(await user_id(ada)) as db:
        line = (await db.scalars(select(AgentActivity))).one()
    assert (line.ok, line.session_id) == (False, None)


async def test_a_set_that_cannot_be_stored_keeps_nothing(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    """Sync refuses item by item. Here one refusal takes back all of it."""
    agent = await connect(ada)
    real = sync_phone

    async def refuses_one(*args: Any, **kwargs: Any) -> Any:
        result = await real(*args, **kwargs)
        result.rejected.append(Rejected(id=uuid4(), code="id_conflict"))
        return result

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(tools_log, "sync", refuses_one)
        assert "internal_error: " in await refused(agent, "log_workout", **told())

    assert await stored(ada) == (0, 0)


# --- Pain -----------------------------------------------------------------------------------


async def test_pain_only_with_consent(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    items = [{"slug": SQUAT, "sets": [{"kg": 60, "reps": 8, "pain": 3}, {"kg": 60, "reps": 8}]}]

    without = await log(agent, items=items)
    nothing_said = await log(agent, date="2026-12-08")
    await ada.post("/api/v1/me/consent/health")
    with_consent = await log(agent, date="2026-12-09", items=items)

    async def pains(answer: dict[str, Any]) -> list[int | None]:
        return [s["pain"] for s in (await detail_of(ada, answer["session_id"]))["sets"]]

    assert without["pain_left_out"] is True and await pains(without) == [None, None]
    assert "pain_left_out" not in nothing_said and "pain_left_out" not in with_consent
    assert await pains(with_consent) == [3, None]


async def test_nothing_that_was_sent_is_logged(
    ada: httpx2.AsyncClient, connect: Connect, caplog: pytest.LogCaptureFixture
) -> None:
    await ada.post("/api/v1/me/consent/health")
    agent = await connect(ada)
    async with system_db() as db:
        name = (await db.scalars(select(OAuthClient.name))).one()
    secret = "knee words"
    sets = [{"kg": 61.717, "reps": 8, "pain": 7, "note": secret}]
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    await log(agent, workout_name=secret, reason=secret, items=[{"slug": SQUAT, "sets": sets}])
    await read(agent, "log_workout", **told(workout_name=secret))
    await refused(agent, "log_workout", **told(items=[{"slug": secret, "sets": sets}]))
    await refused(agent, "log_workout", **told(items=[{"slug": SQUAT, "sets": [{"note": secret}]}]))

    await refused(agent, "log_workout", **told(plan_id=secret, workout_id=secret))

    ours = [r for r in caplog.records if not r.name.startswith(("httpx2", "httpcore2", "asyncio"))]
    said = "\n".join(caplog.handler.format(record) for record in ours)
    assert "Refused: plan_not_found in tool log_workout" in said
    assert secret not in said and "61.717" not in said and "pain" not in said.lower()
    assert not name or name not in said
    async with user_db(await user_id(ada)) as db:
        lines = await db.execute(text("SELECT * FROM agent_activity"))
        assert secret not in str(lines.all())


# --- What is refused ------------------------------------------------------------------------


async def test_a_plan_or_workout_that_is_not_theirs(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    plan, others, gone = (
        await followed(ada),
        await followed(ben),
        await create_plan(ada, plan_document(name="Gone")),
    )
    await ada.delete(f"/api/v1/plans/{gone['id']}")
    agent = await connect(ada)

    not_a_plan = {
        await refused(agent, "log_workout", **told(plan_id=plan_id, workout_id="day-a"))
        for plan_id in (others["id"], gone["id"], str(uuid4()), ORDER)
    }
    not_a_workout = {
        await refused(agent, "log_workout", **told(plan_id=plan["id"], workout_id=workout_id))
        for workout_id in (ORDER, str(uuid4()), "")
    }
    half = {
        await refused(agent, "log_workout", **told(**only))
        for only in ({"plan_id": plan["id"]}, {"workout_id": "day-a"})
    }

    [plan_message], [workout_message], [half_message] = not_a_plan, not_a_workout, half
    assert "plan_not_found: " in plan_message and "workout_not_found: " in workout_message
    assert "plan_and_workout: " in half_message
    assert ORDER not in plan_message + workout_message
    assert await stored(ada) == (0, 0)


async def test_a_workout_of_the_plan_without_a_real_name(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    workout = plan_document()["workouts"][0] | {"name": "  "}
    plan = await followed(ada, workouts=[workout])
    of_plan = {"plan_id": plan["id"], "workout_id": "day-a"}
    agent = await connect(ada)

    message = await refused(agent, "log_workout", **told(workout_name=None, **of_plan))
    await log(agent, **of_plan)

    assert "name_needed: " in message


async def test_only_exercises_the_person_can_see(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    own, others = await own_exercise(ada), await own_exercise(ben, name="Secret lift")
    agent = await connect(ada)

    for slug in (others, "no-such-lift", SQUAT.upper(), f"{SQUAT} "):
        items = [squats(), {"slug": slug, "sets": [{"reps": 5}]}]
        message = await refused(agent, "log_workout", **told(items=items))
        assert "unknown_exercise: " in message and "search_exercises" in message
    assert ORDER not in await refused(
        agent, "log_workout", **told(items=[{"slug": ORDER, "sets": [{"reps": 5}]}])
    )
    assert await stored(ada) == (0, 0)

    await log(agent, items=[{"slug": {"user_text": own}, "sets": [{"kg": 5, "reps": 5}]}])


ONE = {"kg": 60, "reps": 8}


@pytest.mark.parametrize(
    "changes",
    [
        {"items": []},
        {"items": [{"slug": SQUAT, "sets": []}]},
        {"items": [{"slug": SQUAT, "sets": [{}]}]},
        {"items": [{"slug": SQUAT, "sets": [{"kg": 60}]}]},  # 60 kg for how many?
        *(
            {"items": [{"slug": SQUAT, "sets": [ONE | wrong]}]}
            for wrong in (
                {"kg": -1},
                {"kg": 10_000},
                {"kg": "NaN"},
                {"reps": 1001},
                {"reps": -1},
                {"reps": 7.5},
                {"seconds": 36_001},
                {"meters": 1_000_001},
                {"pain": 11},
                {"side": "both"},
                {"note": "x" * 501},
                {"note": "a\x00b"},
                {"weight": 60},
            )
        ),
        {"duration_min": 0},
        {"duration_min": 1441},
        {"workout_name": "x" * 81},
        {"workout_name": " "},
        {"workout_name": "a\x00b"},
        {"workout_name": None},  # and no workout of a plan to take it from
        {"date": "yesterday"},
        {"date": None},
        {"reason": None},
        {"reason": " "},
        {"reason": "x" * 501},
    ],
)
async def test_what_is_wrong_with_it(
    ada: httpx2.AsyncClient, connect: Connect, changes: dict[str, Any]
) -> None:
    message = await refused(await connect(ada), "log_workout", **told(**changes))

    assert "internal_error" not in message
    assert await stored(ada) == (0, 0)


async def test_the_most_there_can_be(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """The limits of the app: every one of them is still taken."""
    most = {
        "kg": 9999.999,
        "reps": 1000,
        "seconds": 36_000,
        "meters": 1_000_000,
        "note": "😀" * 500,
    }
    items = [{"slug": slug, "sets": [most] * 167} for slug in (SQUAT, ROW)]
    agent = await connect(ada)

    answer = await wire(agent, "log_workout", **told(items=[*items, squats(count=166)]))
    more = await refused(
        agent, "log_workout", **told(items=[*items, squats(count=167)], date="2026-12-08")
    )

    assert answer["sets"] == 500
    assert "too_many_sets: " in more
    detail = await detail_of(ada, answer["session_id"])
    assert (detail["sets"][0]["weight_kg"], len(detail["sets"])) == ("9999.999", 500)


async def test_how_many_workouts_agents_can_log(
    ada: httpx2.AsyncClient,
    ben: httpx2.AsyncClient,
    connect: Connect,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """For one person over all agents, in 24 hours. What the person logs does not count."""
    assert tools_log.MOST_WORKOUTS_A_DAY == 50
    monkeypatch.setattr(tools_log, "MOST_WORKOUTS_A_DAY", 2)
    await log_session(ada, await followed(ada), MONDAY - timedelta(days=9), [("60", 8)])
    agent, other = await connect(ada), await connect(ben)
    await log(agent, date="2026-12-01")
    await log(agent, date="2026-12-02")

    message = await refused(agent, "log_workout", **told(date="2026-12-03"))
    again = await read(agent, "log_workout", **told(date="2026-12-02"))
    await log(other, date="2026-12-03")
    clock.advance(minutes=30)
    late = await refused(agent, "log_workout", **told(date="2026-12-03"))

    assert "too_many_workouts: " in message and "too_many_workouts: " in late
    assert again["logged"] is False  # a call sent again still hears that it is in
    async with user_db(await user_id(ada)) as db:
        await db.execute(
            text("UPDATE workout_sessions SET server_updated_at = :then"),
            {"then": clock.current - timedelta(hours=24)},
        )
    await log(agent, date="2026-12-03")


async def test_whatever_somebody_wrote_is_marked(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada, workouts=[plan_document()["workouts"][0] | {"name": ORDER}])
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = :name"), {"name": ORDER})
    call = told(workout_name=None, plan_id=plan["id"], workout_id="day-a")

    answers = [
        await read(agent, "log_workout", **call),
        await read(agent, "log_workout", **call),
        await read(agent, "get_workout_history"),
    ]

    for answer in answers:
        said = [marked for value, marked in strings(answer) if ORDER in value]
        assert said and all(said), answer


async def test_an_agent_that_gave_no_name(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = NULL"))

    answer = await log(agent)

    assert (await detail_of(ada, answer["session_id"]))["logged_by"] == "An agent"


async def test_only_with_the_permission_to_log(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada, ["history:read", "plans:write"])

    assert "missing_permission: " in await refused(agent, "log_workout", **told())
    assert await stored(ada) == (0, 0)


async def test_the_app_can_correct_and_delete_it(ada: httpx2.AsyncClient, connect: Connect) -> None:
    answer = await log(await connect(ada))
    detail = await detail_of(ada, answer["session_id"])
    fixed = {k: v for k, v in detail["sets"][0].items()} | {
        "weight_kg": "65",
        "client_updated_at": datetime(2026, 12, 10, 13, 0, tzinfo=UTC).isoformat(),
    }

    assert (await sync(ada, [], [fixed]))["rejected"] == []

    now = await detail_of(ada, answer["session_id"])
    assert Decimal(now["sets"][0]["weight_kg"]) == 65 and now["logged_by"] == detail["logged_by"]
    assert (await ada.delete(f"/api/v1/sessions/{answer['session_id']}")).status_code == 204


async def test_deleting_the_account_during_a_call(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It waits for the call. Neither ends in a deadlock."""
    agent = await connect(ada)
    first = may_change
    started = asyncio.Event()

    async def slowly(*args: Any, **kwargs: Any) -> None:
        await first(*args, **kwargs)
        started.set()
        await asyncio.sleep(0.3)

    monkeypatch.setattr(tools_log, "may_change", slowly)
    call = asyncio.create_task(agent.call("log_workout", **told()))
    await asyncio.wait_for(started.wait(), 10)
    gone = await ada.request("DELETE", "/api/v1/me", json={"confirm_email": "ada@example.org"})

    assert gone.status_code == 204
    assert not (await call).get("isError")
