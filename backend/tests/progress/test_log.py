"""The training log Progress reads once: what is in it, and what a period keeps of it."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest

from conftest import SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.progress.log import Lift, TrainingLog, load_log
from gymtracker.progress.periods import Period, period
from workouts_support import (
    MONDAY,
    PLANK,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)  # the Wednesday after MONDAY


async def user_of(http: httpx2.AsyncClient) -> UUID:
    return UUID((await http.get("/api/v1/auth/me")).json()["id"])


async def read(http: httpx2.AsyncClient, now: datetime = NOW) -> TrainingLog:
    async with user_db(await user_of(http)) as db:
        return await load_log(db, now)


async def train(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    started: datetime,
    sets: list[dict[str, Any]],
    *,
    status: str = "finished",
    **session_extra: Any,
) -> str:
    """One session with sets built from keyword arguments of `set_payload`."""
    session = session_payload(plan, started_at=started, status=status) | session_extra
    payloads = [
        set_payload(session["id"], started_at=started + timedelta(minutes=1 + 3 * n), **extra)
        for n, extra in enumerate(sets)
    ]
    result = await sync(http, [session], payloads)
    assert result["rejected"] == [], result
    return str(session["id"])


async def change_settings(http: httpx2.AsyncClient, **changes: Any) -> None:
    settings = (await http.get("/api/v1/me/settings")).json()
    response = await http.put("/api/v1/me/settings", json={**settings, **changes})
    assert response.status_code == 200, response.text


async def test_holds_finished_sessions_and_live_working_sets(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    done = await train(
        http,
        plan,
        MONDAY,
        [
            {"kg": "20", "kind": "warmup"},
            {"kg": "60", "index": 1},
            {"kg": "99", "index": 2, "deleted": True},
        ],
    )
    warmups_only = await train(
        http, plan, MONDAY + timedelta(days=1), [{"kg": "20", "kind": "warmup"}]
    )
    await train(http, plan, MONDAY + timedelta(days=2), [{"kg": "99"}], status="active")
    await train(http, plan, MONDAY + timedelta(days=3), [{"kg": "99"}], status="abandoned")

    log = await read(http)

    assert [(str(s.id), s.index) for s in log.sessions] == [(done, 0), (warmups_only, 1)]
    first, empty = log.sessions
    assert [x.fact.kg for x in first.sets] == [Decimal(60)]
    assert empty.sets == []  # still a session: whoever counts workouts looks at the sets
    assert (first.day, first.weekday) == (date(2026, 12, 7), 0)
    assert (first.workout_id, first.workout_name) == ("day-a", "Day A")
    assert first.duration_s == 3600
    assert first.predicted_s == plan["prediction"]["workouts"]["day-a"]["total_s"]
    assert (log.units, log.today) == ("kg", date(2026, 12, 16))


async def test_a_session_without_an_end_has_no_duration(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY, [{}], ended_at=None, predicted_s=None)

    [session] = (await read(http)).sessions

    assert (session.duration_s, session.predicted_s) == (None, None)


async def test_the_day_is_the_one_it_started_on_in_the_users_zone(
    signed_in_client: SignedInClient,
) -> None:
    """New York is UTC-5 in December: Monday 04:40 UTC is still Sunday 23:40 there."""
    http = await signed_in_client("ada@example.org")
    await change_settings(http, timezone="America/New_York", units="lb")
    plan = await create_plan(http, plan_document())
    await train(http, plan, datetime(2026, 12, 7, 4, 40, tzinfo=UTC), [{}])

    log = await read(http, now=datetime(2026, 12, 17, 3, 0, tzinfo=UTC))

    [session] = log.sessions
    assert (session.day, session.weekday) == (date(2026, 12, 6), 6)  # Sunday
    assert [x.day for x in session.sets] == [date(2026, 12, 6)]
    assert (log.units, log.today) == ("lb", date(2026, 12, 16))


async def test_two_sessions_on_a_day_stay_in_the_order_started(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    evening = await train(http, plan, MONDAY, [{"kg": "62"}, {"kg": "64", "index": 1}])
    morning = await train(http, plan, MONDAY - timedelta(hours=9), [{"kg": "60"}])

    sessions = (await read(http)).sessions

    assert [(str(s.id), s.index) for s in sessions] == [(morning, 0), (evening, 1)]
    assert [s.day for s in sessions] == [date(2026, 12, 7)] * 2
    assert [[x.fact.kg for x in s.sets] for s in sessions] == [[60], [62, 64]]


async def test_records_come_from_the_whole_history(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY - timedelta(weeks=60), [{"kg": "100"}])
    await train(http, plan, MONDAY, [{"kg": "90"}])  # not a record, whatever the period
    await train(http, plan, MONDAY + timedelta(days=1), [{"kg": "105"}])

    log = await read(http)

    best = log.sessions[2].sets[0].fact.id
    assert log.records == {best}
    assert [s.index for s in log.within(period("4w", log.today))] == [1, 2]


async def test_lifts_carry_their_library_row(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY, [{}, {"item_id": "a-row", "slug": ROW}])

    lifts = (await read(http)).lifts

    assert set(lifts) == {SQUAT, ROW}
    squat = lifts[SQUAT]
    assert (squat.name, squat.equipment, squat.measure) == (
        "Barbell Squat",
        "barbell",
        "weight_reps",
    )
    assert squat.primary == ["quadriceps"]
    assert squat.secondary
    assert squat.pattern
    assert (squat.unilateral, lifts[ROW].unilateral) == (False, True)


@pytest.mark.parametrize(
    ("sets", "measure", "unilateral"),
    [
        ([{"kg": "40", "reps": 10}], "weight_reps", False),
        ([{"kg": None, "reps": None, "duration_s": 40, "side": "left"}], "time", True),
        ([{"kg": None, "reps": None, "distance_m": 30}], "distance", False),
        ([{"kg": "0", "reps": 12}], "reps", False),
    ],
)
async def test_a_lift_without_a_library_row_is_read_from_its_sets(
    signed_in_client: SignedInClient,
    sets: list[dict[str, Any]],
    measure: str,
    unilateral: bool,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    custom = {
        "name": "Sled Drag",
        "equipment": "machine",
        "body_region": "lower",
        "measure": "reps",
        "primary_muscles": ["quadriceps"],
    }
    slug = (await http.post("/api/v1/exercises", json=custom)).json()["slug"]
    await train(http, plan, MONDAY, [{**extra, "slug": slug} for extra in sets])
    assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    log = await read(http)

    assert log.lifts == {
        slug: Lift(
            slug=slug,
            name=None,
            equipment="",
            primary=[],
            secondary=[],
            measure=measure,
            pattern="",
            unilateral=unilateral,
        )
    }
    assert len(log.sessions[0].sets) == 1


async def test_another_users_custom_exercise_gives_no_name_or_muscles(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    custom = {
        "name": "Sled Drag",
        "equipment": "machine",
        "body_region": "lower",
        "measure": "reps",
        "primary_muscles": ["quadriceps"],
    }
    slug = (await bob.post("/api/v1/exercises", json=custom)).json()["slug"]
    await train(ada, await create_plan(ada, plan_document()), MONDAY, [{"slug": slug}])

    lift = (await read(ada)).lifts[slug]

    assert (lift.name, lift.equipment, lift.primary, lift.secondary) == (None, "", [], [])


async def test_within_keeps_the_days_of_the_period(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for days in (-1, 0, 2, 3, 30):
        await train(http, plan, MONDAY + timedelta(days=days), [{}])

    log = await read(http)
    week = log.within(Period(first=date(2026, 12, 7), last=date(2026, 12, 9)))

    assert [s.day.day for s in week] == [7, 9]  # both ends count
    # "All" hides nothing, also not a session from a clock that runs ahead.
    assert log.within(period("all", log.today)) == log.sessions


async def test_a_caller_without_settings_is_an_error() -> None:
    """Every account has a settings row, so this is a fault, not an empty log."""
    async with user_db(uuid4()) as db:
        with pytest.raises(RuntimeError, match="settings"):
            await load_log(db, NOW)


async def test_an_empty_history(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    log = await read(http)

    assert (log.sessions, log.lifts, log.records) == ([], {}, set())


async def test_another_users_sets_never_appear(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    await train(ada, await create_plan(ada, plan_document()), MONDAY, [{"kg": "60"}])
    theirs = await create_plan(bob, plan_document())
    await train(bob, theirs, MONDAY, [{"kg": "200", "item_id": "a-row", "slug": PLANK}])

    log = await read(ada)

    assert [[x.fact.kg for x in s.sets] for s in log.sessions] == [[Decimal(60)]]
    assert set(log.lifts) == {SQUAT}


async def test_held_lifts_come_from_the_active_plan(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY, [{"pain": 6}])
    assert (await read(http)).held == {}  # no plan is followed yet

    await activate(http, plan["id"])

    assert (await read(http)).held == {SQUAT: "pain"}


async def test_the_lighter_week_is_the_users_own_day(signed_in_client: SignedInClient) -> None:
    """Sunday 6 December, 23:00 UTC, is Monday in Helsinki: already week 2."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(
        http, plan_document(started_on="2026-11-30", deload={"every_weeks": 2})
    )
    await activate(http, plan["id"])
    await train(http, plan, MONDAY - timedelta(days=7), [{}])
    sunday_night = datetime(2026, 12, 6, 23, 0, tzinfo=UTC)
    assert (await read(http, sunday_night)).held == {}

    await change_settings(http, timezone="Europe/Helsinki")

    assert (await read(http, sunday_night)).held == {SQUAT: "deload"}


async def test_at_most_eight_queries_however_many_lifts(
    signed_in_client: SignedInClient, sample_dataset: list[dict[str, Any]]
) -> None:
    slugs = [record["id"].lower() for record in sample_dataset][:40]
    assert len(slugs) == 40
    counts = []
    for email, lifts in [("few@example.org", 3), ("many@example.org", 40)]:
        http = await signed_in_client(email)
        plan = await create_plan(http, plan_document())
        await activate(http, plan["id"])
        await train(http, plan, MONDAY, [{"slug": slug} for slug in slugs[:lifts]])
        user_id = await user_of(http)

        async with user_db(user_id) as db:
            with counted_queries() as statements:
                log = await load_log(db, NOW)

        assert len(log.lifts) == lifts
        assert all(lift.name for lift in log.lifts.values())
        counts.append(len(statements))

    assert counts[0] == counts[1] <= 8
