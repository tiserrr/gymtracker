"""Today's workout (Review Focus 2): the user's time zone decides the day, not the server's."""

from datetime import UTC, datetime, timedelta
from typing import Any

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
    assert utc_today["workouts"] == []  # Tuesday: a rest day in this plan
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

    clock.advance(minutes=20)  # Thursday 00:10 in Helsinki
    assert (await http.get(TODAY)).json()["workouts"] == []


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
        "active_session_id": None,
    }
