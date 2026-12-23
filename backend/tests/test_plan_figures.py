"""What the plan list says about a plan: since when it is followed and how often it was done."""

from datetime import datetime, timedelta
from typing import Any

import httpx2
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock, SignedInClient
from workouts_support import (
    MONDAY,
    PLANS,
    activate,
    counted_queries,
    create_plan,
    plan_document,
    session_payload,
    sync,
)


async def figures(http: httpx2.AsyncClient) -> dict[str, tuple[Any, int]]:
    body = (await http.get(PLANS)).json()
    return {p["id"]: (p["followed_since"], p["workouts_done"]) for p in body}


async def done(http: httpx2.AsyncClient, plan: dict[str, Any], days: int, **extra: Any) -> str:
    session = session_payload(plan, started_at=MONDAY + timedelta(days=days), **extra)
    result = await sync(http, [session])
    assert result["rejected"] == [], result
    return str(session["id"])


async def test_a_new_plan_is_not_followed_and_has_nothing_done(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create_plan(http, plan_document())
    assert (plan["followed_since"], plan["workouts_done"]) == (None, 0)


async def test_followed_since_is_when_it_was_activated(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create_plan(http, plan_document())
    activated = (await http.post(f"{PLANS}/{plan['id']}/activate")).json()
    assert datetime.fromisoformat(activated["followed_since"]) == clock.current


async def test_workouts_done_counts_finished_sessions_of_each_plan(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    first = await create_plan(http, plan_document())
    second = await create_plan(http, plan_document())
    unused = await create_plan(http, plan_document())
    await activate(http, first["id"])
    await done(http, first, 0)
    deleted = await done(http, first, 2)
    await done(http, first, 4)
    await done(http, second, 1)
    await done(http, first, 7, status="active")
    await done(http, first, 8, status="abandoned")
    assert (await http.delete(f"/api/v1/sessions/{deleted}")).status_code == 204

    counts = {plan_id: count for plan_id, (_, count) in (await figures(http)).items()}
    assert counts == {first["id"]: 2, second["id"]: 1, unused["id"]: 0}
    assert (await http.get(f"{PLANS}/{first['id']}")).json()["workouts_done"] == 2


async def test_another_users_workouts_are_not_counted(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """Sync refuses a session that names a foreign plan, so one is made to by hand: the count
    must still be the caller's own."""
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    mine = await create_plan(ada, plan_document())
    theirs = await create_plan(bob, plan_document())
    await done(ada, mine, 0)
    await done(bob, theirs, 0)
    await done(bob, theirs, 2)
    async with owner_engine.begin() as conn:
        moved = await conn.execute(
            text("UPDATE workout_sessions SET plan_id = :mine WHERE plan_id = :theirs"),
            {"mine": mine["id"], "theirs": theirs["id"]},
        )
    assert moved.rowcount == 2

    assert await figures(ada) == {mine["id"]: (None, 1)}


async def test_the_list_counts_with_one_query(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    for _ in range(3):
        await done(http, await create_plan(http, plan_document()), 0)
    with counted_queries() as statements:
        await figures(http)
    assert len([s for s in statements if "workout_sessions" in s]) == 1
