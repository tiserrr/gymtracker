"""Today's workout (Review Focus 2): the user's time zone decides the day, not the server's."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from conftest import FakeClock, SignedInClient
from workouts_support import (
    MONDAY,
    activate,
    create_plan,
    plan_document,
    session_payload,
    sync,
)

TODAY = "/api/v1/today"
SETTINGS = "/api/v1/me/settings"


async def set_timezone(http: Any, timezone: str) -> None:
    current = (await http.get(SETTINGS)).json()
    response = await http.put(SETTINGS, json={**current, "timezone": timezone})
    assert response.status_code == 200, response.text


async def test_today_uses_user_timezone(signed_in_client: SignedInClient, clock: FakeClock) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())  # Monday, Wednesday, Friday
    await activate(http, plan["id"])
    # Tuesday 06:30 in UTC is still Monday 22:30 in Los Angeles.
    clock.current = datetime(2026, 12, 15, 6, 30, tzinfo=UTC)
    assert clock.current.weekday() == 1

    utc_today = (await http.get(TODAY)).json()
    await set_timezone(http, "America/Los_Angeles")
    la_today = (await http.get(TODAY)).json()

    assert utc_today["plan_id"] == plan["id"]
    # Tuesday: no workout of its own, so Monday's Day A, not done, waits.
    assert [(w["workout_id"], w["reason"]) for w in utc_today["workouts"]] == [("day-a", "waiting")]
    assert la_today["workouts"] == [
        {
            "workout_id": "day-a",
            "name": "Day A",
            "predicted_s": plan["prediction"]["workouts"]["day-a"]["total_s"],
            "reason": "weekday",
        }
    ]
    assert la_today["active_session_id"] is None


async def test_today_just_before_midnight(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    await set_timezone(http, "Europe/Helsinki")  # UTC+2 in December
    clock.current = datetime(2026, 12, 16, 21, 50, tzinfo=UTC)  # Wednesday 23:50 in Helsinki

    assert [w["workout_id"] for w in (await http.get(TODAY)).json()["workouts"]] == ["day-b"]

    clock.advance(minutes=20)  # Thursday 00:10 in Helsinki: Monday's Day A still waits
    thursday = (await http.get(TODAY)).json()["workouts"]
    assert [(w["workout_id"], w["reason"]) for w in thursday] == [("day-a", "waiting")]


async def test_today_rotation_next_after_last_finished(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document(schedule="rotation"))
    await activate(http, plan["id"])

    async def next_up() -> list[tuple[str, str]]:
        body = (await http.get(TODAY)).json()
        return [(w["workout_id"], w["reason"]) for w in body["workouts"]]

    assert await next_up() == [("day-a", "next_in_rotation")]  # nothing done yet: the first

    await sync(http, [session_payload(plan, 0, started_at=MONDAY)])
    assert await next_up() == [("day-b", "next_in_rotation")]

    # An unfinished session does not move the rotation on, but it is offered to resume.
    active = session_payload(plan, 1, started_at=MONDAY + timedelta(days=1), status="active")
    await sync(http, [active])
    body = (await http.get(TODAY)).json()
    assert body["active_session_id"] == active["id"]
    assert await next_up() == [("day-b", "next_in_rotation")]

    await sync(http, [session_payload(plan, 2, started_at=MONDAY + timedelta(days=2))])
    assert await next_up() == [("day-a", "next_in_rotation")]  # wraps round


async def test_today_without_an_active_plan(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    await create_plan(http, plan_document())  # created but never activated

    assert (await http.get(TODAY)).json() == {
        "plan_id": None,
        "workouts": [],
        "week": [],
        "next": None,
        "done_this_week": 0,
        "done_sessions": [],
        "rotated_from": None,
        "active_session_id": None,
        "unseen_agent_changes": [],
    }


def at(day: int, hour: int = 12, minute: int = 0, month: int = 12) -> datetime:
    return datetime(2026, month, day, hour, minute, tzinfo=UTC)


async def start_plan(
    http: Any, clock: FakeClock, started: datetime, **overrides: Any
) -> dict[str, Any]:
    """Create a plan and start following it at `started`, then leave the clock there."""
    plan = await create_plan(http, plan_document(**overrides))
    clock.current = started
    await activate(http, plan["id"])
    return plan


def offered(body: dict[str, Any]) -> list[tuple[str, str]]:
    return [(w["workout_id"], w["reason"]) for w in body["workouts"]]


def states(body: dict[str, Any]) -> dict[str, str]:
    return {w["workout_id"]: w["state"] for w in body["week"]}


async def test_waiting_workout_is_offered(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await start_plan(http, clock, at(6))  # the Sunday before
    await sync(http, [session_payload(plan, 0, started_at=MONDAY)])
    clock.current = at(10)  # Thursday

    body = (await http.get(TODAY)).json()

    assert offered(body) == [("day-b", "waiting")]
    assert states(body) == {"day-a": "done", "day-b": "waiting", "day-c": "upcoming"}
    done_a = body["week"][0]
    assert (done_a["weekday"], done_a["done_on"]) == (0, "2026-12-07")
    assert done_a["predicted_s"] == plan["prediction"]["workouts"]["day-a"]["total_s"]
    assert body["next"] == {"workout_id": "day-c", "date": "2026-12-11"}
    assert body["done_this_week"] == 1


async def test_deleted_workout_waits_again(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await start_plan(http, clock, at(6))
    day_b = session_payload(plan, 1, started_at=MONDAY + timedelta(days=2))
    await sync(http, [session_payload(plan, 0, started_at=MONDAY), day_b])
    clock.current = at(10)

    assert (await http.get(TODAY)).json()["workouts"] == []  # Monday and Wednesday are done

    assert (await http.delete(f"/api/v1/sessions/{day_b['id']}")).status_code == 204
    assert offered((await http.get(TODAY)).json()) == [("day-b", "waiting")]


async def test_week_follows_the_users_zone(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await start_plan(http, clock, at(1))
    await sync(http, [session_payload(plan, 0, started_at=at(6, 15, 30))])  # Sunday 15:30 UTC
    clock.current = at(10)

    assert states((await http.get(TODAY)).json())["day-a"] == "waiting"  # UTC: last week's

    await set_timezone(http, "Asia/Tokyo")  # Monday 00:30 there: this week's
    assert states((await http.get(TODAY)).json())["day-a"] == "done"


async def test_week_turns_at_local_midnight(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    await set_timezone(http, "Europe/Berlin")
    plan = await start_plan(http, clock, at(1))
    await sync(http, [session_payload(plan, 0, started_at=MONDAY)])

    clock.current = at(13, 22, 30)  # Sunday 23:30 in Berlin: the old week
    body = (await http.get(TODAY)).json()
    assert states(body)["day-a"] == "done"
    assert body["done_this_week"] == 1

    clock.current = at(13, 23, 30)  # Monday 00:30 in Berlin: a new week, Day A is today's
    body = (await http.get(TODAY)).json()
    assert states(body) == {"day-a": "today", "day-b": "upcoming", "day-c": "upcoming"}
    assert offered(body) == [("day-a", "weekday")]
    assert body["done_this_week"] == 0


async def test_week_with_a_clock_change_has_its_boundaries(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    # In Europe/Berlin the clocks went back on Sunday 25 October 2026: that week has 7 days
    # of 24 hours plus one, and Monday 19 October starts at 22:00 UTC the evening before.
    http = await signed_in_client("ada@example.org")
    await set_timezone(http, "Europe/Berlin")
    plan = await start_plan(http, clock, at(1, month=10))
    before = session_payload(plan, 0, started_at=at(18, 21, 30, month=10))  # Sunday, last week
    after = session_payload(plan, 1, started_at=at(18, 22, 30, month=10))  # Monday 00:30
    # The upper bound is the one the clock change moves: Monday 26 October 00:00 in Berlin is
    # 23:00 UTC on the 25th, not 22:00.
    last = session_payload(plan, 2, started_at=at(25, 22, 30, month=10))  # Sunday 23:30
    next_week = session_payload(plan, 0, started_at=at(25, 23, 30, month=10))  # Monday 00:30
    await sync(http, [before, after, last, next_week])

    clock.current = at(25, 22, 45, month=10)  # Sunday 23:45 in Berlin
    body = (await http.get(TODAY)).json()

    assert states(body)["day-a"] == "waiting"  # neither Sunday's session nor next week's is A's
    assert states(body)["day-b"] == "done"
    assert states(body)["day-c"] == "done"  # Sunday 23:30 in Berlin is still this week
    assert body["done_this_week"] == 2  # the 23:30 UTC one belongs to the next week


async def test_sessions_of_another_plan_do_not_count_as_done(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    other = await create_plan(http, plan_document(name="Other plan"))
    await start_plan(http, clock, at(6))
    await sync(http, [session_payload(other, 0, started_at=MONDAY)])
    clock.current = at(10)

    body = (await http.get(TODAY)).json()

    assert states(body)["day-a"] == "waiting"
    assert offered(body) == [("day-a", "waiting")]
    assert body["done_this_week"] == 1  # it still counts as training this week


async def test_unfinished_session_is_not_done(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await start_plan(http, clock, at(6))
    await sync(http, [session_payload(plan, 0, started_at=MONDAY, status="active")])
    clock.current = at(10)

    body = (await http.get(TODAY)).json()

    assert states(body)["day-a"] == "waiting"
    assert body["done_this_week"] == 0


async def test_rotation_as_before(signed_in_client: SignedInClient, clock: FakeClock) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await start_plan(http, clock, at(6), schedule="rotation")
    await sync(http, [session_payload(plan, 0, started_at=MONDAY)])
    clock.current = at(10)

    body = (await http.get(TODAY)).json()

    assert offered(body) == [("day-b", "next_in_rotation")]
    assert states(body) == {"day-a": "open", "day-b": "open", "day-c": "open"}
    assert body["next"] is None
    assert body["done_this_week"] == 1


async def test_weekdays_plan_without_any_day_falls_back_to_rotation(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    """Spec §3 rule 6: a weekdays plan where no workout has a day is offered in rotation."""
    http = await signed_in_client("ada@example.org")
    document = plan_document(schedule="weekdays")
    for workout in document["workouts"]:
        workout["weekday"] = None
    plan = await create_plan(http, document)
    clock.current = at(6)
    await activate(http, plan["id"])

    body = (await http.get(TODAY)).json()

    assert offered(body) == [("day-a", "next_in_rotation")]
    assert body["next"] is None
    assert states(body) == {"day-a": "open", "day-b": "open", "day-c": "open"}


async def test_no_plan_has_an_empty_week(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    body = (await http.get(TODAY)).json()
    assert (body["week"], body["next"], body["workouts"]) == ([], None, [])


async def test_today_signed_out_is_401(api: Any) -> None:
    assert (await api.get(TODAY)).status_code == 401


async def test_the_sessions_counted_are_named(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    other_plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    clock.current = at(16)  # Wednesday
    last_week = session_payload(plan, 2, started_at=at(11))
    second = session_payload(other_plan, 0, started_at=at(15))  # any plan counts for the week
    first = session_payload(plan, 0, started_at=at(14))
    active = session_payload(plan, 1, started_at=at(16, 11), status="active")
    await sync(http, [last_week, second, first, active])

    # Another user's workouts are not among them.
    stranger = await signed_in_client("bo@example.org")
    theirs = await create_plan(stranger, plan_document())
    await sync(stranger, [session_payload(theirs, 0, started_at=at(15))])

    body = (await http.get(TODAY)).json()
    assert body["done_sessions"] == [first["id"], second["id"]]
    assert body["done_this_week"] == 2
    assert body["rotated_from"] is None  # a plan with weekdays goes by the week


async def test_a_rotation_names_the_session_it_went_on_from(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document(schedule="rotation"))
    await activate(http, plan["id"])
    clock.current = at(16)
    stranger = await signed_in_client("bo@example.org")
    theirs = await create_plan(stranger, plan_document(schedule="rotation"))
    await activate(stranger, theirs["id"])
    await sync(stranger, [session_payload(theirs, 0, started_at=at(15))])
    assert (await http.get(TODAY)).json()["rotated_from"] is None  # nothing done yet

    last_week = session_payload(plan, 0, started_at=at(11))
    other_plan = await create_plan(http, plan_document())
    await sync(http, [last_week, session_payload(other_plan, 1, started_at=at(15))])
    body = (await http.get(TODAY)).json()
    assert body["rotated_from"]["session_id"] == last_week["id"]
    assert datetime.fromisoformat(body["rotated_from"]["started_at"]) == at(11)
    assert last_week["id"] not in body["done_sessions"]  # it was not this week
    assert body["workouts"][0]["workout_id"] == "day-b"


async def test_a_rotation_goes_on_from_the_higher_id_of_two_started_together(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document(schedule="rotation"))
    await activate(http, plan["id"])
    clock.current = at(16)
    a = {**session_payload(plan, 0, started_at=at(15)), "id": str(UUID(int=2))}
    b = {**session_payload(plan, 1, started_at=at(15)), "id": str(UUID(int=1))}
    await sync(http, [a])
    await sync(http, [b])
    body = (await http.get(TODAY)).json()
    assert body["rotated_from"]["session_id"] == a["id"]
    assert body["workouts"][0]["workout_id"] == "day-b"  # after Day A
