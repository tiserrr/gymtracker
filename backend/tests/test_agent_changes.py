"""What agents changed in a plan, for the person to look at: the list, "seen", and taking back."""

import asyncio
from datetime import datetime
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock, SignedInClient
from workouts_support import (
    PLANS,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    plan_document,
)

pytestmark = pytest.mark.usefixtures("seeded_library")
Json = dict[str, Any]


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


async def by_an_agent(owner_engine: AsyncEngine, plan: Json, *numbers: int, why: str = "") -> None:
    """Those revisions of the plan, as if an agent had made them."""
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE plan_revisions SET actor_kind = 'agent', actor_label = 'Helper', "
                "reason = nullif(:why, '') WHERE plan_id = :plan AND number = ANY(:numbers)"
            ),
            {"numbers": list(numbers), "plan": plan["id"], "why": why},
        )


async def change(http: httpx2.AsyncClient, plan: Json, *ops: Json) -> Json:
    current = (await http.get(f"{PLANS}/{plan['id']}")).json()
    body = {"base_revision_id": current["revision_id"], "ops": list(ops)}
    answer = await http.patch(f"{PLANS}/{plan['id']}", json=body)
    assert answer.status_code == 200, answer.text
    changed: Json = answer.json()
    return changed


def rest(set_id: str, seconds: int) -> Json:
    return {"op": "update", "id": set_id, "fields": {"rest_s": seconds}}


async def unseen(http: httpx2.AsyncClient, plan: Json) -> list[Json]:
    answer = await http.get(f"{PLANS}/{plan['id']}/unseen-agent-changes")
    assert answer.status_code == 200, answer.text
    found: list[Json] = answer.json()
    return found


async def unseen_ids(http: httpx2.AsyncClient, plan: Json) -> list[str]:
    return [found["revision_id"] for found in await unseen(http, plan)]


async def seen(http: httpx2.AsyncClient, plan: Json, *ids: str) -> httpx2.Response:
    url = f"{PLANS}/{plan['id']}/revisions/seen"
    return await http.post(url, json={"revision_ids": list(ids)})


async def undo(http: httpx2.AsyncClient, plan: Json, target: str, /, **body: Any) -> Any:
    url = f"{PLANS}/{plan['id']}/revisions/{target}/undo"
    return await http.post(url, json={"mode": "only_this", **body})


# --- The list ---------------------------------------------------------------------------------


async def test_only_what_agents_changed_and_only_in_this_plan(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan, other = await create_plan(ada, plan_document()), await create_plan(ada, plan_document())
    made = [await change(ada, plan, rest("a-squat-0", seconds)) for seconds in (30, 40, 50)]
    assert await unseen(ada, plan) == []

    await by_an_agent(owner_engine, plan, 2, 4)

    assert await unseen_ids(ada, plan) == [made[2]["revision_id"], made[0]["revision_id"]]
    assert await unseen(ada, other) == []


async def test_a_change_brings_all_the_line_and_the_review_show(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    swap = {"op": "update", "id": "a-squat", "fields": {"exercise": ROW}}
    made = await change(ada, plan, swap)
    await by_an_agent(owner_engine, plan, 2, why="No rack on Mondays")

    [found] = await unseen(ada, plan)

    assert (found["agent"], found["reason"]) == ("Helper", "No rack on Mondays")
    assert (found["revision_id"], found["plan_id"]) == (made["revision_id"], plan["id"])
    assert (found["kind"], found["whole_plan"], found["unseen"]) == ("changed", False, True)
    assert found["workouts"] == [{"name": "Day A", "weekday": 0}]
    assert found["lines"][0]["key"] == "exercise_swapped"
    assert datetime.fromisoformat(found["at"]).tzinfo is not None
    names = {e["slug"]: (e["name"], e["is_custom"]) for e in found["exercises"]}
    assert names[SQUAT] == ("Barbell Squat", False)
    assert set(names) == {SQUAT, ROW}


async def test_a_private_exercise_is_marked_as_the_persons_own(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    mine = {
        "name": "Garage Rope Thing",
        "equipment": "other",
        "body_region": "upper",
        "primary_muscles": ["lats"],
        "measure": "reps",
    }
    created = await ada.post("/api/v1/exercises", json=mine)
    assert created.status_code == 201, created.text
    slug = created.json()["slug"]
    plan = await create_plan(ada, plan_document())
    await change(ada, plan, {"op": "update", "id": "a-row", "fields": {"exercise": slug}})
    await by_an_agent(owner_engine, plan, 2)

    [found] = await unseen(ada, plan)

    assert {e["name"]: e["is_custom"] for e in found["exercises"]}["Garage Rope Thing"] is True


async def test_a_deleted_plan_has_nothing_to_look_at(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)
    assert (await ada.delete(f"{PLANS}/{plan['id']}")).status_code == 204

    assert await unseen(ada, plan) == []


async def test_the_plan_the_list_of_plans_and_today_say_which_are_unseen(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan, other = await create_plan(ada, plan_document()), await create_plan(ada, plan_document())
    await activate(ada, plan["id"])
    assert (await ada.get("/api/v1/today")).json()["unseen_agent_changes"] == []
    for one in (plan, other):
        await change(ada, one, rest("a-squat-0", 30))
        await change(ada, one, rest("a-squat-0", 40))
        await by_an_agent(owner_engine, one, 2, 3)
    ids, of_other = await unseen_ids(ada, plan), await unseen_ids(ada, other)
    assert len(ids) == 2

    assert (await ada.get(f"{PLANS}/{plan['id']}")).json()["unseen_agent_changes"] == ids
    listed = {p["id"]: p["unseen_agent_changes"] for p in (await ada.get(PLANS)).json()}
    assert listed == {plan["id"]: ids, other["id"]: of_other}
    # Today speaks only of what the person trains by.
    assert (await ada.get("/api/v1/today")).json()["unseen_agent_changes"] == ids


async def test_at_most_fifty_are_listed_newest_first(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    for seconds in range(30, 82):
        newest = await change(ada, plan, rest("a-squat-0", seconds))
    await by_an_agent(owner_engine, plan, *range(2, 54))

    ids = await unseen_ids(ada, plan)

    assert (len(ids), ids[0]) == (50, newest["revision_id"])
    assert (await ada.get(PLANS)).json()[0]["unseen_agent_changes"] == ids


async def test_the_number_of_queries_does_not_grow_with_the_changes(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)
    with counted_queries() as one:
        await unseen(ada, plan)
    for seconds in range(31, 36):
        await change(ada, plan, rest("a-row-0", seconds))
    await by_an_agent(owner_engine, plan, *range(2, 8))

    with counted_queries() as many:
        assert len(await unseen(ada, plan)) == 6

    assert len(many) == len(one)


# --- Seen -------------------------------------------------------------------------------------


async def test_exactly_the_named_ones_are_seen_and_the_first_time_counts(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine, clock: FakeClock
) -> None:
    plan = await create_plan(ada, plan_document())
    for seconds in (30, 40, 50):
        await change(ada, plan, rest("a-squat-0", seconds))
    await by_an_agent(owner_engine, plan, 2, 3, 4)
    third, second, first = await unseen_ids(ada, plan)

    assert (await seen(ada, plan, first, second)).status_code == 204

    assert await unseen_ids(ada, plan) == [third]
    at = clock()
    clock.advance(minutes=5)
    assert (await seen(ada, plan, first, second)).status_code == 204  # again: nothing changes
    [exported] = (await ada.post("/api/v1/me/export")).json()["plans"]
    times = [revision["seen_at"] for revision in exported["revisions"]]
    assert times[0] is None and times[3] is None
    assert [datetime.fromisoformat(t) for t in times[1:3]] == [at, at]


async def test_one_that_is_not_of_this_plan_and_none_is_marked(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan, other = await create_plan(ada, plan_document()), await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)

    for stranger in (other["revision_id"], str(uuid4())):
        refused = await seen(ada, plan, made["revision_id"], stranger)
        assert (refused.status_code, refused.json()["error"]["code"]) == (404, "revision_not_found")

    assert await unseen_ids(ada, plan) == [made["revision_id"]]


async def test_another_persons_change_cannot_be_named_beside_ones_own(
    ada: httpx2.AsyncClient, signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    theirs = await create_plan(ada, plan_document())
    made = await change(ada, theirs, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, theirs, 2)
    ben = await signed_in_client("ben@example.org")
    own = await create_plan(ben, plan_document())

    refused = await seen(ben, own, made["revision_id"])
    changed = await change(ben, own, rest("a-squat-0", 40))
    more = {"mode": "restore_before", "seen": [made["revision_id"]]}
    undone = await undo(ben, own, changed["revision_id"], **more)

    assert (refused.status_code, undone.status_code) == (404, 404)
    assert await unseen_ids(ada, theirs) == [made["revision_id"]]


async def test_seen_needs_the_csrf_token_and_one_to_fifty_ids(ada: httpx2.AsyncClient) -> None:
    plan = await create_plan(ada, plan_document())
    assert (await seen(ada, plan)).status_code == 422
    assert (await seen(ada, plan, *[str(uuid4())] * 51)).status_code == 422
    del ada.headers["X-CSRF-Token"]
    refused = await seen(ada, plan, plan["revision_id"])
    assert (refused.status_code, refused.json()["error"]["code"]) == (403, "csrf_failed")


# --- Taking a change back ---------------------------------------------------------------------


async def test_what_the_person_takes_back_is_answered_with_it(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)

    undone = await undo(ada, plan, made["revision_id"])

    assert undone.status_code == 200, undone.text
    assert undone.json()["document"] == plan["document"]
    assert undone.json()["unseen_agent_changes"] == []
    assert await unseen(ada, plan) == []


async def test_a_change_that_could_not_be_taken_back_stays_to_be_looked_at(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    await change(ada, plan, rest("a-squat-0", 40))
    await by_an_agent(owner_engine, plan, 2)

    refused = await undo(ada, plan, made["revision_id"])

    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "nothing_to_undo")
    assert await unseen_ids(ada, plan) == [made["revision_id"]]


async def test_going_back_before_a_change_answers_only_the_later_ones_that_were_shown(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    for seconds in (30, 40, 50):
        await change(ada, plan, rest("a-squat-0", seconds))
    await by_an_agent(owner_engine, plan, 2, 3, 4)
    arrived_meanwhile, shown, target = await unseen_ids(ada, plan)

    undone = await undo(ada, plan, target, mode="restore_before", seen=[shown])

    assert undone.json()["document"] == plan["document"]
    assert undone.json()["unseen_agent_changes"] == [arrived_meanwhile]


async def test_going_back_before_a_change_does_not_answer_an_earlier_one(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    first = await change(ada, plan, rest("a-squat-0", 30))
    second = await change(ada, plan, rest("a-row-0", 40))
    await by_an_agent(owner_engine, plan, 2, 3)
    more = {"mode": "restore_before", "seen": [first["revision_id"]]}

    refused = await undo(ada, plan, second["revision_id"], **more)

    assert refused.status_code == 404
    assert await unseen_ids(ada, plan) == [second["revision_id"], first["revision_id"]]


async def test_undoing_one_does_not_answer_another_that_stays(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    """`seen` names what "restore before" takes back too. With "only this", nothing else is."""
    plan = await create_plan(ada, plan_document())
    first = await change(ada, plan, rest("a-squat-0", 30))
    second = await change(ada, plan, rest("a-row-0", 40))
    await by_an_agent(owner_engine, plan, 2, 3)

    undone = await undo(ada, plan, first["revision_id"], seen=[second["revision_id"]])

    assert (undone.status_code, undone.json()["error"]["code"]) == (422, "invalid_input")
    assert await unseen_ids(ada, plan) == [second["revision_id"], first["revision_id"]]


@pytest.mark.parametrize(
    ("later", "as_it_was"),
    [
        (None, "plan"),
        (rest("c-row-0", 45), "workouts"),  # another workout
        (rest("a-row-0", 45), None),  # the same workout
        ({"op": "update", "id": "plan", "fields": {"name": "Winter"}}, "workouts"),
    ],
)
async def test_it_says_what_is_as_it_was(
    ada: httpx2.AsyncClient, later: Json | None, as_it_was: str | None
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    if later:
        await change(ada, plan, later)

    undone = await undo(ada, plan, made["revision_id"])

    assert undone.json()["as_it_was"] == as_it_was


async def test_a_change_of_two_workouts_is_back_only_when_both_are(
    ada: httpx2.AsyncClient,
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30), rest("c-row-0", 45))
    notes = {"op": "update", "id": "day-c", "fields": {"notes": "Later, in the second of them"}}
    await change(ada, plan, notes)

    undone = await undo(ada, plan, made["revision_id"])

    assert undone.json()["as_it_was"] is None


async def test_a_change_of_the_plan_itself_is_back_only_when_all_is(
    ada: httpx2.AsyncClient,
) -> None:
    plan = await create_plan(ada, plan_document())
    renamed = await change(ada, plan, {"op": "update", "id": "plan", "fields": {"name": "Winter"}})
    await change(ada, plan, rest("a-squat-0", 30))

    undone = await undo(ada, plan, renamed["revision_id"])

    assert undone.json()["as_it_was"] is None


async def test_two_devices_take_the_same_change_back(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)

    answers = await asyncio.gather(*[undo(ada, plan, made["revision_id"]) for _ in range(2)])

    assert sorted(answer.status_code for answer in answers) == [200, 409]
    now = (await ada.get(f"{PLANS}/{plan['id']}")).json()
    assert (now["document"], now["unseen_agent_changes"]) == (plan["document"], [])


async def test_a_repeated_request_answers_the_same(
    ada: httpx2.AsyncClient, owner_engine: AsyncEngine
) -> None:
    plan = await create_plan(ada, plan_document())
    made = await change(ada, plan, rest("a-squat-0", 30))
    await by_an_agent(owner_engine, plan, 2)
    chosen = str(uuid4())

    first = await undo(ada, plan, made["revision_id"], revision_id=chosen)
    again = await undo(ada, plan, made["revision_id"], revision_id=chosen)

    assert first.json() == again.json()
    assert again.json()["revision_id"] == chosen
