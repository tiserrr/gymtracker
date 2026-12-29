"""What the agents did, as the person reads it: changes and workouts by themselves, everything else
put together, a page at a time."""

import base64
import time
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import insert, update
from test_inventory import TOOLS

from conftest import ConnectAgent as Connect
from conftest import FakeClock, SignedInClient
from gymtracker.agents.activity import READING
from gymtracker.db.engine import user_db
from gymtracker.mcp_server.activity import MOST_LINES, AgentActivity
from gymtracker.oauth.scopes import Scope
from gymtracker.plans.models import PlanRevision
from mcp_support import Caller
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    log_session,
    plan_document,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

ACTIVITY = "/api/v1/agents/activity"
CONNECTIONS = "/api/v1/agents/connections"
WHY = "You asked for it"


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


async def page(person: httpx2.AsyncClient, **params: Any) -> dict[str, Any]:
    answer = await person.get(ACTIVITY, params=params)
    assert answer.status_code == 200, answer.text
    found: dict[str, Any] = answer.json()
    return found


async def lines(person: httpx2.AsyncClient, **params: Any) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = (await page(person, **params))["lines"]
    return found


async def connection_ids(person: httpx2.AsyncClient) -> list[str]:
    return [c["id"] for c in (await person.get(CONNECTIONS)).json()["connections"]]


class Writer:
    """Adds lines as if calls had been made, `minutes` before now."""

    def __init__(self, person: httpx2.AsyncClient, connection: str, clock: FakeClock) -> None:
        self.person, self.connection, self.clock = person, UUID(connection), clock

    async def add(self, *calls: tuple[Any, ...]) -> None:
        """Each is (minutes, tool) or (minutes, tool, error)."""
        user_id = UUID((await self.person.get("/api/v1/auth/me")).json()["id"])
        rows = [
            {
                "user_id": user_id,
                "connection_id": self.connection,
                "tool": tool,
                "at": self.clock() - timedelta(minutes=minutes),
                "ok": not error,
                "error_code": error[0] if error else None,
            }
            for minutes, tool, *error in calls
        ]
        async with user_db(user_id) as db:
            await db.execute(insert(AgentActivity), rows)


@pytest.fixture
async def writer(ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock) -> Writer:
    await connect(ada)
    return Writer(ada, (await connection_ids(ada))[0], clock)


def shape(found: list[dict[str, Any]]) -> list[tuple[Any, ...]]:
    return [(line["tools"], line["calls"], line["error_code"]) for line in found]


# --- Put together ---------------------------------------------------------------------------


async def test_nothing_done_yet(ada: httpx2.AsyncClient) -> None:
    assert await page(ada) == {"lines": [], "more": None}


async def test_reading_in_a_row_is_one_line(ada: httpx2.AsyncClient, writer: Writer) -> None:
    await writer.add(*[(n, "get_exercise") for n in range(3, 40)], (2, "get_plan"), (1, "get_plan"))

    [line] = await lines(ada)

    assert (line["tools"], line["calls"]) == (["get_exercise", "get_plan"], 39)
    assert line["at"] == (writer.clock() - timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
    assert line["agent"] == "Example Agent"
    assert line["connection_id"] == str(writer.connection)
    assert (line["made_something"], line["change"], line["workout"]) == (False, None, None)


async def test_a_pause_of_an_hour_or_a_new_day_starts_a_new_line(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    # It is noon in UTC: 61 minutes is a pause, and 725 minutes ago was the day before.
    await writer.add((0, "get_plan"), (61, "get_plan"), (715, "get_plan"), (725, "get_plan"))

    assert len(await lines(ada)) == 4
    settings = (await ada.get("/api/v1/me/settings")).json()
    await ada.put("/api/v1/me/settings", json=settings | {"timezone": "America/Los_Angeles"})
    assert len(await lines(ada)) == 3  # one evening there


@pytest.mark.parametrize("zone", ["Europe/Kiev", "Asia/Calcutta", "US/Pacific"])
async def test_an_older_name_of_a_time_zone_is_known_too(
    ada: httpx2.AsyncClient, writer: Writer, zone: str
) -> None:
    """Browsers still send them, and PostgreSQL does not know them all."""
    settings = (await ada.get("/api/v1/me/settings")).json()
    saved = await ada.put("/api/v1/me/settings", json=settings | {"timezone": zone})
    assert saved.status_code == 200
    await writer.add((0, "get_plan"), (24 * 60, "get_plan"))

    assert len(await lines(ada)) == 2


async def test_midnight_is_the_persons_also_when_the_clocks_change(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    settings = (await ada.get("/api/v1/me/settings")).json()
    await ada.put("/api/v1/me/settings", json=settings | {"timezone": "Europe/Berlin"})
    # Berlin went back an hour on 25 October 2026: midnight was 22:00 UTC before, 23:00 after.
    for midnight in (
        datetime(2026, 10, 24, 22, tzinfo=UTC),
        datetime(2026, 10, 25, 23, tzinfo=UTC),
    ):
        minutes = (writer.clock() - midnight).total_seconds() / 60
        await writer.add(
            (minutes, "get_plan"), (minutes + 1, "get_plan"), (minutes + 2, "get_plan")
        )

    assert [line["calls"] for line in await lines(ada)] == [1, 2, 1, 2]


async def test_a_look_that_failed_is_lost_among_those_that_worked(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    await writer.add((3, "get_exercise", "exercise_not_found"), (2, "get_plan"))

    assert shape(await lines(ada)) == [(["get_plan"], 2, None)]


async def test_looks_that_all_failed(ada: httpx2.AsyncClient, writer: Writer) -> None:
    await writer.add((3, "get_exercise", "exercise_not_found"), (2, "get_plan", "no_active_plan"))

    assert shape(await lines(ada)) == [(["get_exercise", "get_plan"], 2, "no_active_plan")]


async def test_the_same_failure_again_and_again_is_one_line(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    await writer.add(
        (9, "change_plan", "stale_plan"),
        (8, "change_plan", "nothing_changed"),
        (7, "change_plan", "missing_permission"),
        (6, "change_plan", "missing_permission"),
        (5, "log_workout", "missing_permission"),
        (4, "get_plan"),
        (3, "create_exercise"),
        (2, "create_exercise"),
    )

    assert shape(await lines(ada)) == [
        (["create_exercise"], 2, None),
        (["get_plan"], 1, None),
        (["log_workout"], 1, "missing_permission"),
        (["change_plan"], 2, "missing_permission"),
        (["change_plan"], 2, "nothing_changed"),
    ]


async def test_two_agents_at_the_same_time_are_kept_apart(
    ada: httpx2.AsyncClient, writer: Writer, connect: Connect, clock: FakeClock
) -> None:
    clock.advance(minutes=1)  # so that it is the second in the list
    await connect(ada)
    other = Writer(ada, (await connection_ids(ada))[1], clock)
    for minutes in range(0, 10, 2):
        await writer.add((minutes, "get_plan"))
        await other.add((minutes + 1, "get_profile"))

    assert [line["calls"] for line in await lines(ada)] == [5, 5]
    [line] = await lines(ada, connection_id=str(other.connection))
    assert (line["connection_id"], line["tools"]) == (str(other.connection), ["get_profile"])


async def test_what_a_disconnected_agent_did_stays(ada: httpx2.AsyncClient, writer: Writer) -> None:
    await writer.add((1, "get_plan"))
    await ada.delete(f"{CONNECTIONS}/{writer.connection}")

    assert [line["agent"] for line in await lines(ada)] == ["Example Agent"]
    assert len(await lines(ada, connection_id=str(writer.connection))) == 1


def test_every_tool_that_reads_is_known_as_one() -> None:
    assert {name for name, scope in TOOLS.items() if scope == Scope.HISTORY_READ} == READING


# --- A page at a time -----------------------------------------------------------------------


async def test_page_by_page_every_line_comes_once(ada: httpx2.AsyncClient, writer: Writer) -> None:
    kinds = ["get_plan", "create_exercise"]
    await writer.add(*[(n // 2, kinds[n % 2]) for n in range(14)])  # two at each moment
    whole = await lines(ada, limit=100)

    found: list[dict[str, Any]] = []
    before: dict[str, Any] = {}
    while True:
        answer = await page(ada, limit=3, **before)
        assert len(answer["lines"]) <= 3
        found += answer["lines"]
        if answer["more"] is None:
            break
        before = {"before": answer["more"]}

    assert found == whole
    assert sum(line["calls"] for line in found) == 14
    assert len({line["id"] for line in found}) == len(found)


async def test_new_lines_do_not_shift_the_next_page(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    await writer.add((5, "create_exercise"), (4, "get_plan"), (3, "create_exercise"))
    first = await page(ada, limit=1)
    await writer.add((0, "log_workout", "busy"))

    second = await page(ada, limit=1, before=first["more"])

    assert shape(second["lines"]) == [(["get_plan"], 1, None)]


def place(at: str) -> str:
    return base64.urlsafe_b64encode(f"{at} {uuid4()}".encode()).decode()


@pytest.mark.parametrize(
    "wrong",
    [
        {"limit": 0},
        {"limit": 101},
        {"before": "x"},
        {"before": "~"},
        # Moments that are none in UTC.
        {"before": place("0001-01-01T00:00:00+14:00")},
        {"before": place("9999-12-31T23:59:59-14:00")},
    ],
)
async def test_a_wrong_page_is_refused(ada: httpx2.AsyncClient, wrong: dict[str, Any]) -> None:
    assert (await ada.get(ACTIVITY, params=wrong)).status_code == 422


async def test_as_many_calls_as_are_kept_are_read_quickly(
    ada: httpx2.AsyncClient, writer: Writer
) -> None:
    """20,000 of them, a minute apart, one in ten refused."""
    kinds = [("change_plan", "stale_plan"), *[("get_plan",)] * 9]
    await writer.add(*[(n, *kinds[n % 10]) for n in range(MOST_LINES)])

    started = time.perf_counter()
    answer = await page(ada, limit=30)

    assert time.perf_counter() - started < 2
    assert len(answer["lines"]) == 30


async def test_the_number_of_queries_does_not_grow(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    agent = await connect(ada)
    plan = await followed(ada)
    await swap(agent, plan)
    await told(agent, "2026-12-08")
    with counted_queries() as few:
        assert len(await lines(ada)) == 2
    for day in ("2026-12-07", "2026-12-09"):
        now = (await ada.get(f"/api/v1/plans/{plan['id']}")).json()
        op = {"op": "update", "id": "day-a", "fields": {"name": f"Day of {day}"}}
        await done(agent, "change_plan", plan_id=now["id"], base_revision_id=now["revision_id"],
                   ops=[op], reason=WHY)  # fmt: skip
        await told(agent, day)
    with counted_queries() as many:
        assert len(await lines(ada)) == 6

    assert len(few) == len(many) <= 16


# --- What was changed -----------------------------------------------------------------------


async def followed(person: httpx2.AsyncClient, **changes: Any) -> dict[str, Any]:
    plan = await create_plan(person, plan_document(**changes))
    await activate(person, plan["id"])
    return plan


async def done(agent: Caller, tool: str, **arguments: Any) -> dict[str, Any]:
    result = await agent.call(tool, **arguments)
    assert not result.get("isError"), result
    answer: dict[str, Any] = result["structuredContent"]
    return answer


async def swap(agent: Caller, plan: dict[str, Any]) -> dict[str, Any]:
    return await done(
        agent,
        "swap_exercise",
        plan_id=plan["id"],
        base_revision_id=plan["revision_id"],
        item_id="a-squat",
        new_slug=ROW,
        reason=WHY,
    )


async def told(agent: Caller, day: str) -> dict[str, Any]:
    items = [{"slug": SQUAT, "sets": [{"kg": 60, "reps": 8}] * 3}]
    return await done(agent, "log_workout", date=day, workout_name="Legs", items=items, reason=WHY)


async def test_a_change_says_what_where_and_with_which_exercises(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent, plan = await connect(ada), await followed(ada)
    made = await swap(agent, plan)

    [line] = await lines(ada)

    change = line["change"]
    assert line["made_something"] is True
    assert (line["tools"], line["calls"], line["workout"]) == (["swap_exercise"], 1, None)
    assert change["plan_id"] == plan["id"]
    assert change["revision_id"] == made["revision_id"]
    assert change["kind"] == "changed"
    assert change["workouts"] == [{"name": "Day A", "weekday": 0}]
    assert change["whole_plan"] is False
    assert change["lines"][0]["key"] == "exercise_swapped"
    assert change["lines"][0]["exercises"] == [SQUAT, ROW]
    exercises = {e["slug"]: e for e in change["exercises"]}
    assert set(exercises) == {SQUAT, ROW}
    assert exercises[SQUAT]["name"] == "Barbell Squat"
    assert exercises[SQUAT]["images"]
    assert exercises[SQUAT]["is_custom"] is False


async def test_a_change_says_whether_the_person_has_looked_at_it(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent, plan = await connect(ada), await followed(ada)
    made = await swap(agent, plan)
    assert (await lines(ada))[0]["change"]["unseen"] is True

    seen = f"/api/v1/plans/{plan['id']}/revisions/seen"
    answer = await ada.post(seen, json={"revision_ids": [made["revision_id"]]})

    assert answer.status_code == 204, answer.text
    assert (await lines(ada))[0]["change"]["unseen"] is False


async def test_a_change_of_the_plan_itself_and_of_a_workout_that_is_gone(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent, plan = await connect(ada), await followed(ada)
    for op in (
        {"op": "update", "id": "plan", "fields": {"name": "Winter"}},
        {"op": "delete", "id": "day-b"},
    ):
        plan = (await ada.get(f"/api/v1/plans/{plan['id']}")).json()
        await done(agent, "change_plan", plan_id=plan["id"], base_revision_id=plan["revision_id"],
                   ops=[op], reason=WHY)  # fmt: skip

    for line in await lines(ada):
        assert (line["change"]["whole_plan"], line["change"]["workouts"]) == (True, [])


async def test_two_workouts_with_one_name_cannot_be_told_apart(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    document = plan_document()
    document["workouts"][1]["name"] = "Day A"
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    await swap(await connect(ada), plan)

    [line] = await lines(ada)

    assert line["change"]["whole_plan"] is True


async def test_a_new_plan_and_a_change_taken_back(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    agent, plan = await connect(ada), await followed(ada)
    made = await swap(agent, plan)
    clock.advance(minutes=1)
    made_id = made["revision_id"]
    await done(agent, "undo_plan_change", plan_id=plan["id"], base_revision_id=made_id,
               revision_id=made_id, reason=WHY)  # fmt: skip
    clock.advance(minutes=1)
    document = plan_document(name="Second")
    await done(agent, "create_plan", document=document, reason=WHY)

    new, undone, _ = await lines(ada)

    assert (new["change"]["kind"], new["change"]["lines"]) == ("made", [])
    assert undone["change"]["kind"] == "undone"


async def test_a_change_from_before_lines_were_kept(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    made = await swap(await connect(ada), plan)
    user_id = UUID((await ada.get("/api/v1/auth/me")).json()["id"])
    async with user_db(user_id) as db:
        wanted = PlanRevision.id == UUID(made["revision_id"])
        await db.execute(update(PlanRevision).where(wanted).values(summary=None))

    [line] = await lines(ada)

    assert (line["change"]["lines"], line["change"]["whole_plan"]) == ([], True)


async def test_a_deleted_plan_leaves_the_line_without_a_way_to_it(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    await swap(await connect(ada), plan)
    assert (await ada.delete(f"/api/v1/plans/{plan['id']}")).status_code < 300

    [line] = await lines(ada)

    assert line["made_something"] is True
    assert line["change"]["plan_id"] is None
    assert line["change"]["workouts"] == [{"name": "Day A", "weekday": 0}]


async def test_a_revision_that_is_nowhere(ada: httpx2.AsyncClient, writer: Writer) -> None:
    user_id = UUID((await ada.get("/api/v1/auth/me")).json()["id"])
    await writer.add((1, "change_plan"), (2, "log_workout"))
    async with user_db(user_id) as db:
        for tool, column in (("change_plan", "plan_revision_id"), ("log_workout", "session_id")):
            row = AgentActivity.tool == tool
            await db.execute(update(AgentActivity).where(row).values({column: uuid4()}))

    for line in await lines(ada):
        assert line["made_something"] is True
        assert (line["change"], line["workout"]) == (None, None)


# --- What was logged ------------------------------------------------------------------------


async def test_a_logged_workout_has_its_day_and_its_blocks(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    await log_session(ada, plan, MONDAY - timedelta(days=7), [("50", 8)])
    logged = await told(await connect(ada), "2026-12-08")

    [line] = await lines(ada)

    assert line["workout"] == {
        "id": logged["session_id"],
        "date": "2026-12-08",
        "name": "Legs",
        "blocks": [True, False, False],  # the first is a personal best
    }


async def test_a_workout_deleted_since(ada: httpx2.AsyncClient, connect: Connect) -> None:
    logged = await told(await connect(ada), "2026-12-08")
    assert (await ada.delete(f"/api/v1/sessions/{logged['session_id']}")).status_code < 300

    [line] = await lines(ada)

    assert (line["made_something"], line["workout"]) == (True, None)


async def test_a_workout_that_was_there_already(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    agent = await connect(ada)
    await told(agent, "2026-12-08")
    clock.advance(minutes=1)
    await told(agent, "2026-12-08")

    again, first = await lines(ada)

    assert (again["made_something"], first["made_something"]) == (False, True)
