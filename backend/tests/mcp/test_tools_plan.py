"""The tools that change a plan: with a name and a reason, all or nothing, once, only what was
asked, only the person's own, and only exercises that exist."""

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine
from test_tools_read import (
    MOST_BYTES,
    ORDER,
    followed,
    own_exercise,
    plain,
    read,
    refused,
    strings,
    user_id,
    wire,
)

from conftest import ConnectAgent as Connect
from conftest import SignedInClient
from gymtracker.audit.models import AuditLog
from gymtracker.db.engine import system_db, user_db
from gymtracker.exercises.models import Exercise
from gymtracker.mcp_server import tools_plan
from gymtracker.mcp_server.activity import AgentActivity
from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.plans.document import PlanDocument
from gymtracker.plans.models import Plan, PlanRevision
from workouts_support import (
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    plan_document,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

REFERENCE = json.loads(
    (Path(__file__).resolve().parents[3] / "fixtures" / "reference-plan.json").read_text("utf-8")
)
WHY = "You said the squats feel easy"
LANDMINE = "landmine-press"
SLOWER = [{"op": "update", "id": "a-squat-0", "fields": {"rest_s": 180}}]
RENAME = [{"op": "update", "id": "day-a", "fields": {"name": "Legs"}}]


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.fixture
async def ben(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ben@example.org")


async def in_app(http: httpx2.AsyncClient, plan_id: str) -> dict[str, Any]:
    answer = await http.get(f"/api/v1/plans/{plan_id}")
    assert answer.status_code == 200, answer.text
    plan: dict[str, Any] = answer.json()
    return plan


async def history_of(http: httpx2.AsyncClient, plan_id: str) -> list[dict[str, Any]]:
    revisions: list[dict[str, Any]] = (await http.get(f"/api/v1/plans/{plan_id}/revisions")).json()
    return revisions


async def app_change(
    http: httpx2.AsyncClient, plan_id: str, ops: list[dict[str, Any]]
) -> dict[str, Any]:
    now = await in_app(http, plan_id)
    changed = await http.patch(
        f"/api/v1/plans/{plan_id}", json={"base_revision_id": now["revision_id"], "ops": ops}
    )
    assert changed.status_code == 200, changed.text
    plan: dict[str, Any] = changed.json()
    return plan


def on(plan: dict[str, Any], **more: Any) -> dict[str, Any]:
    """The arguments every change of this plan needs."""
    return {
        "plan_id": plan["id"],
        "base_revision_id": plan["revision_id"],
        "reason": WHY,
        **more,
    }


def exercise(slug: str, **extra: Any) -> dict[str, Any]:
    target = {"kind": "reps", "min": 8, "max": 12}
    return {"type": "exercise", "exercise": slug, "sets": [{"target": target}], **extra}


def add(slug: str, **extra: Any) -> list[dict[str, Any]]:
    return [{"op": "insert", "parent_id": "a-main", "index": 0, "entity": exercise(slug, **extra)}]


DOUBLE = exercise(SQUAT, id="day-a")  # an id the plan has
LONG_WHY = "x" + "😀" * 499
ODD: dict[str, Any] = {
    "name": "My odd lift",
    "equipment": "other",
    "body_region": "upper",
    "measure": "weight_reps",
    "primary_muscles": ["chest"],
    "reason": WHY,
}


async def saved(person: UUID) -> dict[str, int]:
    """How much there is of what these tools make."""
    async with user_db(person) as db:
        counts = {
            table.__tablename__: await db.scalar(select(func.count()).select_from(table))
            for table in (Plan, PlanRevision)
        }
        own = select(func.count()).where(Exercise.user_id == person)
        return {**counts, "exercises": await db.scalar(own)}  # type: ignore[dict-item]


async def only_line(person: UUID) -> AgentActivity:
    """Of one call. The clock of the tests stands still, so of several none is the last."""
    async with user_db(person) as db:
        return (await db.scalars(select(AgentActivity))).one()


# --- Changing -------------------------------------------------------------------------------


async def test_a_change_has_the_agents_name_and_reason(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    answer = await read(agent, "change_plan", **on(plan, ops=SLOWER))

    now = await in_app(ada, plan["id"])
    async with system_db() as db:
        name = (await db.scalars(select(OAuthClient.name))).one()
    newest = (await history_of(ada, plan["id"]))[-1]
    assert (newest["actor_kind"], newest["actor_label"]) == ("agent", name)
    assert (newest["reason"], newest["id"]) == (WHY, answer["revision_id"])
    assert now["revision_id"] == answer["revision_id"]
    assert answer["what_changed"] == [
        {"user_text": "Day A: Barbell Squat: rest from 2:00 to 3:00 (set 1)"}
    ]
    assert {p["workout_id"]["user_text"]: p["seconds"] for p in answer["predicted"]} == {
        key: value["total_s"] for key, value in now["prediction"]["workouts"].items()
    }
    assert answer["predicted_week_s"] == now["prediction"]["week_total_s"]
    line = await only_line(await user_id(ada))
    assert (line.tool, line.ok) == ("change_plan", True)
    assert str(line.plan_revision_id) == answer["revision_id"]


async def test_an_agent_that_gave_no_name(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = NULL"))

    await read(agent, "change_plan", **on(plan, ops=SLOWER))

    assert (await history_of(ada, plan["id"]))[-1]["actor_label"] == "An agent"


async def test_the_security_log_has_each_change_without_what_it_was(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)
    await read(agent, "change_plan", **on(plan, ops=RENAME))

    async with system_db() as db:
        entries = await db.scalars(select(AuditLog).where(AuditLog.action == "agent_plan_change"))
        [entry] = entries.all()
        connection = (await db.scalars(select(AgentConnection.id))).one()
    assert entry.actor_user_id == await user_id(ada)
    assert entry.target == str(connection)
    assert entry.meta == {"plan_id": plan["id"], "revision": "2"}


async def test_nothing_else_in_the_plan_changes(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """Read, change one thing, and send texts and entities back in the form they were read in."""
    plan = await create_plan(ada, REFERENCE)
    await activate(ada, plan["id"])
    agent = await connect(ada)
    seen = await read(agent, "get_plan")
    first = seen["document"]["workouts"][0]
    squat = first["sections"][1]["items"][0]

    answer = await read(
        agent,
        "change_plan",
        plan_id=seen["plan_id"],
        base_revision_id=seen["revision_id"],
        reason=WHY,
        ops=[
            {"op": "update", "id": first["id"], "fields": {"name": first["name"]}},
            {"op": "delete", "id": squat["id"]},
            {
                "op": "insert",
                "parent_id": first["sections"][1]["id"],
                "index": 0,
                "entity": squat | {"notes": "New"},
            },
            {
                "op": "update",
                "id": "plan",
                "fields": {"substitutions": seen["document"].get("substitutions", [])},
            },
        ],
    )

    expected = json.loads(json.dumps(REFERENCE))
    expected["workouts"][0]["sections"][1]["items"][0]["notes"] = "New"
    now = (await in_app(ada, plan["id"]))["document"]
    assert PlanDocument.model_validate(now) == PlanDocument.model_validate(expected)
    assert len(answer["what_changed"]) == 1


async def test_what_reading_leaves_out_may_be_missing(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """Reading leaves out what is empty, also where the plan insists on a field."""
    bare = {"type": "exercise", "id": "bare", "exercise": SQUAT, "sets": []}
    document = plan_document(substitutions=[{"avoid": "deadlift", "use": ROW, "reason": ""}])
    document["workouts"][0]["sections"][0]["items"].append(bare)
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    agent = await connect(ada)
    seen = (await read(agent, "get_plan"))["document"]
    copy = {k: v for k, v in seen["workouts"][0]["sections"][0]["items"][-1].items() if k != "id"}
    assert "sets" not in copy and "reason" not in seen["substitutions"][0]

    section_b = plan["document"]["workouts"][1]["sections"][0]["id"]
    ops: list[dict[str, Any]] = [
        {"op": "insert", "parent_id": section_b, "index": 0, "entity": copy},
        {
            "op": "update",
            "id": "plan",
            "fields": {
                "substitutions": [*seen["substitutions"], {"avoid": "bench dips", "use": ROW}]
            },
        },
    ]
    await read(agent, "change_plan", **on(plan, ops=ops))

    now = (await in_app(ada, plan["id"]))["document"]
    assert now["workouts"][1]["sections"][0]["items"][0]["sets"] == []
    assert [s["avoid"] for s in now["substitutions"]] == ["deadlift", "bench dips"]
    assert now["substitutions"][0] == document["substitutions"][0]


async def test_a_warm_up_without_sets_stays_that_way(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """Left out, its sets would become the usual ones."""
    document = plan_document()
    document["workouts"][0]["sections"][0]["items"][0]["warmup"] = {"enabled": True, "sets": []}
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    agent = await connect(ada)
    seen = (await read(agent, "get_plan"))["document"]
    warmup = seen["workouts"][0]["sections"][0]["items"][0]["warmup"]

    ops = [{"op": "update", "id": "b-squat", "fields": {"warmup": warmup}}]
    await read(agent, "change_plan", **on(plan, ops=ops))

    now = (await in_app(ada, plan["id"]))["document"]["workouts"][1]["sections"][0]["items"]
    assert [i["warmup"] for i in now if i["id"] == "b-squat"] == [{"enabled": True, "sets": []}]


async def test_ids_are_made_where_there_are_none(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    workout = {"name": "Day D", "sections": [{"items": [exercise(ROW, warmup={"enabled": True})]}]}
    ops = [*add(SQUAT), {"op": "insert", "parent_id": "plan", "index": 3, "entity": workout}]

    await read(await connect(ada), "change_plan", **on(plan, ops=ops))

    workouts = (await in_app(ada, plan["id"]))["document"]["workouts"]
    new = workouts[0]["sections"][0]["items"][0]
    last = workouts[3]
    item = last["sections"][0]["items"][0]
    made = [new["id"], new["sets"][0]["id"], last["id"], last["sections"][0]["id"], item["id"]]
    assert all(str(UUID(made_id)) == made_id for made_id in made)
    assert item["warmup"] == {"enabled": True, "sets": [{"percent": 40, "reps": 10}]}


async def test_a_text_that_was_shortened_does_not_replace_the_whole_one(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    notes = "ж" * 20_000
    document = plan_document(notes=notes)
    document["workouts"][0]["notes"] = notes
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    agent = await connect(ada)
    seen = await wire(agent, "get_plan", workout_id="day-a")
    short = seen["document"]["workouts"][0]["notes"]
    assert short["user_text"].endswith("…")

    ops = [{"op": "update", "id": "day-a", "fields": {"notes": short}}]
    message = await refused(agent, "change_plan", **on(plan, ops=ops))
    whole = seen["document"] | {"workouts": seen["document"]["workouts"][:1]}
    copied = await refused(agent, "create_plan", document=whole, reason=WHY)

    assert "text_shortened: " in message and "text_shortened: " in copied
    assert (await in_app(ada, plan["id"]))["revision_id"] == plan["revision_id"]
    ops = [{"op": "update", "id": "day-a", "fields": {"notes": "And so on…"}}]
    await read(agent, "change_plan", **on(plan, ops=ops))


@pytest.mark.parametrize("follows_another", [True, False])
async def test_a_shortened_text_of_any_plan_is_not_copied(
    ada: httpx2.AsyncClient, connect: Connect, follows_another: bool
) -> None:
    """Every plan can be read, so a text can come from one the person does not follow."""
    if follows_another:
        await followed(ada)
    long = plan_document(name="Long", notes="ж" * 20_000)
    long["workouts"][0]["notes"] = "ж" * 20_000
    draft = await create_plan(ada, long)
    agent = await connect(ada)
    seen = await wire(agent, "get_plan", plan_id=draft["id"], workout_id="day-a")
    assert "shortened" in seen["cut"]

    whole = seen["document"] | {"workouts": seen["document"]["workouts"][:1], "name": "Copy"}
    message = await refused(agent, "create_plan", document=whole, reason=WHY)

    assert "text_shortened: " in message


async def test_an_outline_does_not_replace_the_whole_workout(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)
    seen = (await read(agent, "get_plan", workout_id="day-b"))["document"]
    outline = seen["workouts"][0]
    assert outline["only_an_outline"] is True and "only_an_outline" not in seen["workouts"][1]

    ops = [
        {"op": "delete", "id": "day-a"},
        {"op": "insert", "parent_id": "plan", "index": 0, "entity": outline},
    ]
    put_back = await refused(agent, "change_plan", **on(plan, ops=ops))
    copied = await refused(agent, "create_plan", document=seen, reason=WHY, make_active=True)

    assert all("is only an outline" in message for message in (put_back, copied))
    assert (await in_app(ada, plan["id"]))["revision_id"] == plan["revision_id"]


async def test_a_change_that_changes_nothing(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    same = [{"op": "update", "id": "day-a", "fields": {"name": "Day A"}}]

    message = await refused(await connect(ada), "change_plan", **on(plan, ops=same))

    assert "nothing_changed: " in message
    assert len(await history_of(ada, plan["id"])) == 1


@pytest.mark.parametrize(
    ("ops", "code", "help_"),
    [
        ([*SLOWER, {"op": "delete", "id": ORDER}], "unknown_id", "Operation 2"),
        ([{"op": "delete", "id": "plan"}], "unknown_id", "Operation 1"),
        (
            [{"op": "insert", "parent_id": "plan", "index": 0, "entity": exercise(SQUAT)}],
            "wrong_parent_type",
            "section",
        ),
        (
            [{"op": "move", "id": "a-row", "parent_id": "a-main", "index": 9}],
            "index_out_of_range",
            "index",
        ),
        (
            [{"op": "update", "id": "a-squat-0", "fields": {"rest_s": 5000}}],
            "invalid_fields",
            "rest_s: Input should be less than or equal to 900",
        ),
        (
            [{"op": "update", "id": "a-squat", "fields": {"sets": []}}],
            "invalid_fields",
            "tempo",
        ),
        (
            [{"op": "insert", "parent_id": "a-main", "index": 0, "entity": {"type": "exercise"}}],
            "invalid_fields",
            "exercise: Field required",
        ),
        (
            [
                {
                    "op": "insert",
                    "parent_id": "a-main",
                    "index": 0,
                    "entity": exercise(SQUAT, id="day-a"),
                }
            ],
            "duplicate_id",
            "Leave the id out",
        ),
        (
            [{"op": "update", "id": "day-a", "fields": {"weekday": 2}}],
            "invalid_document",
            "weekday",
        ),
        ([{"op": "rename", "id": "day-a"}], "invalid_ops", "Operation 1"),
        ([{"op": "delete"}], "invalid_ops", "id: Field required"),
        (
            [{"op": "update", "id": "day-a", "fields": {"notes": "a\x00b"}}],
            "invalid_text",
            "character",
        ),
    ],
)
async def test_what_is_wrong_with_an_operation(
    ada: httpx2.AsyncClient,
    connect: Connect,
    ops: list[dict[str, Any]],
    code: str,
    help_: str,
) -> None:
    plan = await followed(ada)

    message = await refused(await connect(ada), "change_plan", **on(plan, ops=ops))

    assert f"{code}: " in message and help_ in message and ORDER not in message
    assert await in_app(ada, plan["id"]) == plan | {
        key: (await in_app(ada, plan["id"]))[key] for key in ("is_active", "followed_since")
    }
    assert (await only_line(await user_id(ada))).error_code == code


# --- Reasons --------------------------------------------------------------------------------

MakeCall = Callable[[dict[str, Any]], dict[str, Any]]
# How each tool is called on a plan whose newest change is its second.
CALLS: dict[str, MakeCall] = {
    "create_plan": lambda plan: {"document": plan_document(name="Another"), "reason": WHY},
    "change_plan": lambda plan: on(plan, ops=SLOWER),
    "swap_exercise": lambda plan: on(plan, item_id="a-squat", new_slug=ROW),
    "undo_plan_change": lambda plan: on(plan, revision_id=plan["revision_id"]),
    "create_exercise": lambda plan: dict(ODD),
}
every_tool = pytest.mark.parametrize("tool", CALLS)


async def changed_once(http: httpx2.AsyncClient) -> dict[str, Any]:
    """A plan the person follows, whose newest revision is a change of theirs."""
    plan = await followed(http)
    return await app_change(http, plan["id"], RENAME)


@every_tool
async def test_no_reason_no_change(ada: httpx2.AsyncClient, connect: Connect, tool: str) -> None:
    plan = await changed_once(ada)
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)
    arguments = CALLS[tool](plan)

    del arguments["reason"]
    assert "reason" in await refused(agent, tool, **arguments)
    for reason in ("", "   ", "\u200b", "...", "x" * 501, "a\x00b"):
        assert "reason" in await refused(agent, tool, **arguments, reason=reason), reason

    assert await saved(ada_id) == before
    await read(agent, tool, **arguments, reason="x" * 500)
    assert await saved(ada_id) != before


# --- All or nothing -------------------------------------------------------------------------

ANSWERS = {
    "create_plan": "PlanMade",
    "change_plan": "PlanChanged",
    "swap_exercise": "PlanChanged",
    "undo_plan_change": "PlanUndone",
    "create_exercise": "ExerciseMade",
}


@every_tool
async def test_a_failure_while_answering_keeps_nothing(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch, tool: str
) -> None:
    """The answer is the last thing made. If that fails, the agent hears of an error, so the
    change must not be there."""
    plan = await changed_once(ada)
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)

    def broken(**_: Any) -> None:
        raise RuntimeError("no answer")

    monkeypatch.setattr(tools_plan, ANSWERS[tool], broken)
    message = await refused(agent, tool, **CALLS[tool](plan))

    assert "internal_error: " in message
    assert await saved(ada_id) == before
    assert (await in_app(ada, plan["id"]))["revision_id"] == plan["revision_id"]
    line = await only_line(ada_id)
    assert (line.ok, line.plan_revision_id) == (False, None)
    async with system_db() as db:
        entries = select(func.count()).where(AuditLog.action == "agent_plan_change")
        assert await db.scalar(entries) == 0


# --- Again, and at the same moment ----------------------------------------------------------


@every_tool
async def test_a_call_sent_again_does_nothing_more(
    ada: httpx2.AsyncClient, connect: Connect, tool: str
) -> None:
    """An agent whose answer got lost calls again with the same arguments."""
    plan = await changed_once(ada)
    agent, ada_id = await connect(ada), await user_id(ada)
    arguments = CALLS[tool](plan)
    first = await read(agent, tool, **arguments)
    after = await saved(ada_id)

    again = await agent.call(tool, **arguments)

    assert await saved(ada_id) == after
    said = again["content"][0]["text"]
    if tool == "create_plan":
        answer = again["structuredContent"]
        assert (answer["plan_id"], answer["already_there"]) == (first["plan_id"], True)
    elif tool == "create_exercise":
        assert "similar_exists: " in said and first["slug"] in said
    else:
        assert "stale_plan: " in said and "list_plan_changes" in said


async def test_a_stale_base_says_what_to_read(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    now = await app_change(ada, plan["id"], RENAME)
    other = await create_plan(ada, plan_document(name="Not followed"))
    await app_change(ada, other["id"], RENAME)
    agent = await connect(ada)

    message = await refused(agent, "change_plan", **on(plan, ops=SLOWER))
    elsewhere = await refused(agent, "change_plan", **on(other, ops=SLOWER))

    assert "stale_plan: " in message and "get_plan" in message
    assert elsewhere == message
    assert (await in_app(ada, plan["id"]))["revision_id"] == now["revision_id"]


@pytest.mark.parametrize("tool", ["change_plan", "swap_exercise", "undo_plan_change"])
async def test_the_app_and_an_agent_at_the_same_moment(
    ada: httpx2.AsyncClient, connect: Connect, tool: str
) -> None:
    plan = await changed_once(ada)
    agent = await connect(ada)
    body = {"base_revision_id": plan["revision_id"], "ops": SLOWER}

    for _ in range(4):
        plan = await in_app(ada, plan["id"])
        body["base_revision_id"] = plan["revision_id"]
        in_the_app, by_agent = await asyncio.gather(
            ada.patch(f"/api/v1/plans/{plan['id']}", json=body),
            agent.call(tool, **CALLS[tool](plan)),
        )
        won = in_the_app.status_code == 200
        assert won or in_the_app.json()["error"]["code"] == "plan_changed"
        assert won is by_agent.get("isError", False)
        if won:
            assert "stale_plan: " in by_agent["content"][0]["text"]
        # Ready for the next round. The newest change is a real one, so that it can be undone.
        ready = [
            {"op": "update", "id": "a-squat", "fields": {"exercise": SQUAT}},
            {"op": "update", "id": "a-squat-0", "fields": {"rest_s": 61}},
        ]
        plan = await app_change(ada, plan["id"], ready)
    numbers = [revision["number"] for revision in await history_of(ada, plan["id"])]
    assert numbers == list(range(1, len(numbers) + 1))


@every_tool
async def test_deleting_the_account_during_a_call(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch, tool: str
) -> None:
    """It waits for the call. Neither ends in a deadlock."""
    plan = await changed_once(ada)
    agent = await connect(ada)
    find = tools_plan.may_change  # the first thing each tool does
    started = asyncio.Event()

    async def slowly(*args: Any, **kwargs: Any) -> None:
        await find(*args, **kwargs)
        started.set()
        await asyncio.sleep(0.3)

    monkeypatch.setattr(tools_plan, "may_change", slowly)
    call = asyncio.create_task(agent.call(tool, **CALLS[tool](plan)))
    await asyncio.wait_for(started.wait(), 10)
    gone = await ada.request("DELETE", "/api/v1/me", json={"confirm_email": "ada@example.org"})

    assert gone.status_code == 204
    assert not (await call).get("isError")


async def test_two_new_exercises_of_one_name_at_once(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)

    answers = await asyncio.gather(*(agent.call("create_exercise", **ODD) for _ in range(2)))
    plans = await asyncio.gather(
        *(agent.call("create_plan", document=plan_document(), reason=WHY) for _ in range(2))
    )

    assert sorted(answer.get("isError", False) for answer in answers) == [False, True]
    assert len({answer["structuredContent"]["plan_id"] for answer in plans}) == 1
    assert await saved(await user_id(ada)) == {"plans": 1, "plan_revisions": 1, "exercises": 1}


# --- Exercises that exist ---------------------------------------------------------------------


async def test_an_exercise_that_is_not_there_saves_nothing(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    """Invented, somebody else's, and one the person deleted: the same answer."""
    plan = await followed(ada)
    others = await own_exercise(ben, name="Secret lift")
    deleted = await own_exercise(ada)
    await ada.delete(f"/api/v1/exercises/{deleted}")
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)

    for slug in ("made_up_press", others, deleted):
        group = {
            "type": "group",
            "kind": "superset",
            "rounds": 3,
            "rest_after_round_s": 60,
            "members": [
                {"exercise": s, "target": {"kind": "reps", "min": 5, "max": 5}}
                for s in (SQUAT, slug)
            ],
        }
        swap = [{"avoid": "deadlift", "use": slug, "reason": "Back"}]
        ways: list[tuple[str, dict[str, Any]]] = [
            ("change_plan", on(plan, ops=[*RENAME, *add(slug)])),
            ("change_plan", on(plan, ops=[{**add(slug)[0], "entity": group}])),
            (
                "change_plan",
                on(plan, ops=[{"op": "update", "id": "a-row", "fields": {"exercise": slug}}]),
            ),
            (
                "change_plan",
                on(plan, ops=[{"op": "update", "id": "plan", "fields": {"substitutions": swap}}]),
            ),
            ("create_plan", {"document": plan_document(substitutions=swap), "reason": WHY}),
        ]
        messages = {await refused(agent, tool, **arguments) for tool, arguments in ways}
        said = {message.split("unknown_exercise: ")[1] for message in messages}
        assert len(said) == 1 and slug in said.pop()
        assert "exercise_not_found: " in await refused(
            agent, "swap_exercise", **on(plan, item_id="a-squat", new_slug=slug)
        )

    assert await saved(ada_id) == before
    own = await own_exercise(ada, name="Mine")
    await read(agent, "change_plan", **on(plan, ops=add(own)))


async def test_a_text_to_avoid_does_not_make_an_exercise_exist(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """What to avoid may be any words, so it says nothing about the library."""
    swap = {"avoid": "deadlift", "use": ROW, "reason": ""}
    plan = await followed(ada, substitutions=[swap])

    message = await refused(await connect(ada), "change_plan", **on(plan, ops=add("deadlift")))

    assert "unknown_exercise: " in message


async def test_what_is_no_slug_is_not_repeated(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)

    message = await refused(
        await connect(ada), "change_plan", **on(plan, ops=[*add(ORDER), *add("made_up")])
    )

    assert "unknown_exercise: " in message and "made_up" in message and ORDER not in message


async def test_a_plan_with_a_deleted_exercise_can_still_be_changed(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    own = await own_exercise(ada)
    document = plan_document()
    document["workouts"][0]["sections"][0]["items"][1]["exercise"] = own
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    await ada.delete(f"/api/v1/exercises/{own}")
    agent = await connect(ada)

    changed = await read(agent, "change_plan", **on(plan, ops=RENAME))
    gone = await read(
        agent,
        "change_plan",
        **on(
            {"id": plan["id"], "revision_id": changed["revision_id"]},
            ops=[{"op": "delete", "id": "a-row"}],
        ),
    )
    # Undoing brings it back: the plan is again what the person had.
    await read(
        agent,
        "undo_plan_change",
        **on(
            {"id": plan["id"], "revision_id": gone["revision_id"]}, revision_id=gone["revision_id"]
        ),
    )

    items = (await in_app(ada, plan["id"]))["document"]["workouts"][0]["sections"][0]["items"]
    assert [item["exercise"] for item in items] == [SQUAT, own]


# --- Swapping -------------------------------------------------------------------------------


async def test_a_swap_is_the_one_of_the_app(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """Sets, reps, rest and cues stay. The weight was for the old lift."""
    plan = await followed(ada)

    answer = await read(
        await connect(ada), "swap_exercise", **on(plan, item_id="a-squat", new_slug=LANDMINE)
    )

    was = plan["document"]["workouts"][0]["sections"][0]["items"][0]
    now = (await in_app(ada, plan["id"]))["document"]["workouts"][0]["sections"][0]["items"][0]
    assert now == was | {
        "exercise": LANDMINE,
        "sets": [prescribed | {"weight_kg": None} for prescribed in was["sets"]],
    }
    [line] = plain(answer["what_changed"])
    assert line.startswith("Day A: Barbell Squat swapped for ")


async def test_swapping_one_of_a_superset(ada: httpx2.AsyncClient, connect: Connect) -> None:
    target = {"kind": "reps", "min": 5, "max": 5}
    pair = {
        "type": "group",
        "id": "pair",
        "kind": "superset",
        "rounds": 3,
        "rest_after_round_s": 60,
        "members": [
            {"id": "one", "exercise": SQUAT, "target": target, "weight_kg": "50"},
            {"id": "two", "exercise": ROW, "target": target, "weight_kg": "20"},
        ],
    }
    document = plan_document()
    document["workouts"][0]["sections"][0]["items"] = [pair]
    plan = await create_plan(ada, document)

    await read(
        await connect(ada),
        "swap_exercise",
        **on(plan, item_id={"user_text": "one"}, new_slug=LANDMINE),
    )

    now = (await in_app(ada, plan["id"]))["document"]["workouts"][0]["sections"][0]["items"][0]
    was = plan["document"]["workouts"][0]["sections"][0]["items"][0]
    assert now["members"] == [
        was["members"][0] | {"exercise": LANDMINE, "weight_kg": None},
        was["members"][1],
    ]


async def test_a_swap_that_cannot_be_made(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    said = {
        await refused(agent, "swap_exercise", **on(plan, item_id=item_id, new_slug=ROW))
        for item_id in (ORDER, "day-a", "a-squat-0", "plan", str(uuid4()))
    }
    same = await refused(agent, "swap_exercise", **on(plan, item_id="a-squat", new_slug=SQUAT))

    [message] = said
    assert "item_not_found: " in message and ORDER not in message
    assert "nothing_changed: " in same
    assert len(await history_of(ada, plan["id"])) == 1


# --- Undoing --------------------------------------------------------------------------------


async def test_undo_brings_back_what_was_there(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await changed_once(ada)
    agent = await connect(ada)

    answer = await read(
        agent, "undo_plan_change", **on(plan, revision_id=plan["revision_id"], reason="Not that")
    )

    newest = (await history_of(ada, plan["id"]))[-1]
    assert answer["done"] is True and answer["revision_id"] == newest["id"]
    assert (newest["undoes_revision_id"], newest["reason"]) == (plan["revision_id"], "Not that")
    assert newest["actor_kind"] == "agent"
    assert plain(answer["what_changed"]) == ["Day A: Renamed from Legs"]
    assert (await in_app(ada, plan["id"]))["document"]["workouts"][0]["name"] == "Day A"


async def test_undo_asks_when_later_changes_touched_the_same(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    first = await changed_once(ada)
    await app_change(ada, first["id"], SLOWER)
    third = [{"op": "update", "id": "day-a", "fields": {"name": "Squats", "notes": "New"}}]
    plan = await app_change(ada, first["id"], third)
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)

    asked = await read(agent, "undo_plan_change", **on(plan, revision_id=first["revision_id"]))

    assert asked["done"] is False and "revision_id" not in asked
    [later] = asked["changed_again"]
    assert later["revision_id"] == plan["revision_id"]
    assert plain(later["what_changed"]) == [
        "Squats: Renamed from Legs",
        "Squats: Notes changed",
    ]
    assert "only_this" in asked["next"] and "restore_before" in asked["next"]
    assert await saved(ada_id) == before
    line = await only_line(ada_id)
    assert (line.ok, line.plan_revision_id) == (True, None)

    restored = await read(
        agent,
        "undo_plan_change",
        **on(plan, revision_id=first["revision_id"], mode="restore_before"),
    )
    assert restored["done"] is True
    assert (await in_app(ada, plan["id"]))["document"] == PlanDocument.model_validate(
        plan_document()
    ).model_dump(mode="json")


async def test_undo_anyway_keeps_the_newer(ada: httpx2.AsyncClient, connect: Connect) -> None:
    both = [{"op": "update", "id": "day-a", "fields": {"name": "Legs", "notes": "Old"}}]
    plan = await followed(ada)
    first = await app_change(ada, plan["id"], both)
    plan = await app_change(ada, plan["id"], [{**RENAME[0], "fields": {"name": "Squats"}}])
    agent = await connect(ada)

    done = await read(
        agent,
        "undo_plan_change",
        **on(plan, revision_id=first["revision_id"], mode="only_this"),
    )
    plan = {"id": plan["id"], "revision_id": done["revision_id"]}
    nothing = await refused(
        agent,
        "undo_plan_change",
        **on(plan, revision_id=first["revision_id"], mode="only_this"),
    )

    day = (await in_app(ada, plan["id"]))["document"]["workouts"][0]
    assert (day["name"], day["notes"]) == ("Squats", "")
    assert "nothing_to_undo: " in nothing


async def test_undo_that_the_plan_no_longer_allows(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """The day is taken by now."""
    plan = await followed(ada)
    first = await app_change(
        ada, plan["id"], [{"op": "update", "id": "day-a", "fields": {"weekday": 5}}]
    )
    plan = await app_change(
        ada, plan["id"], [{"op": "update", "id": "day-b", "fields": {"weekday": 0}}]
    )

    message = await refused(
        await connect(ada), "undo_plan_change", **on(plan, revision_id=first["revision_id"])
    )

    assert "cannot_undo: " in message and "restore_before" in message


async def test_undoing_what_is_so_already(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    slower = await app_change(ada, plan["id"], SLOWER)
    back = [{"op": "update", "id": "a-squat-0", "fields": {"rest_s": 120}}]
    now = await app_change(ada, plan["id"], back)

    message = await refused(
        await connect(ada),
        "undo_plan_change",
        **on(now, revision_id=slower["revision_id"], mode="restore_before"),
    )

    assert "nothing_changed: " in message
    assert len(await history_of(ada, plan["id"])) == 3


async def test_undoing_what_is_no_change_of_the_plan(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    plan, others = await followed(ada), await changed_once(ben)
    other_plan = await create_plan(ada, plan_document(name="Other"))
    agent = await connect(ada)

    said = {
        await refused(agent, "undo_plan_change", **on(plan, revision_id=revision))
        for revision in (others["revision_id"], other_plan["revision_id"], str(uuid4()), ORDER)
    }
    made = await refused(agent, "undo_plan_change", **on(plan, revision_id=plan["revision_id"]))

    [message] = said
    assert "revision_not_found: " in message and "list_plan_changes" in message
    assert "cannot_undo_creation: " in made


# --- A new plan -----------------------------------------------------------------------------


async def test_a_new_plan_leaves_the_followed_one_alone(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    answer = await read(agent, "create_plan", document=plan_document(name="New"), reason=WHY)

    made = await in_app(ada, answer["plan_id"])
    assert (made["is_active"], made["revision_id"]) == (False, answer["revision_id"])
    assert answer["active"] is False and "no_longer_followed" not in answer
    assert (await in_app(ada, plan["id"]))["is_active"] is True
    [first] = await history_of(ada, answer["plan_id"])
    assert (first["actor_kind"], first["reason"]) == ("agent", WHY)
    line = await only_line(await user_id(ada))
    assert str(line.plan_revision_id) == answer["revision_id"]
    assert answer["predicted_week_s"] == made["prediction"]["week_total_s"]


async def test_a_draft_can_be_read_changed_and_undone(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """All of it on the new plan. The one the person follows is not touched."""
    plan = await followed(ada)
    before = await in_app(ada, plan["id"])
    agent = await connect(ada)
    made = await read(agent, "create_plan", document=plan_document(name="Draft"), reason=WHY)

    [listed] = [p for p in (await read(agent, "get_profile"))["plans"] if not p["followed"]]
    draft = await read(agent, "get_plan", plan_id=listed["plan_id"])
    assert (listed["plan_id"], listed["name"]) == (made["plan_id"], {"user_text": "Draft"})
    assert (draft["revision_id"], draft["followed"]) == (made["revision_id"], False)

    base = {"id": draft["plan_id"], "revision_id": draft["revision_id"]}
    changed = await read(agent, "change_plan", **on(base, ops=SLOWER))
    seen = await read(agent, "get_plan", plan_id=draft["plan_id"])
    assert seen["revision_id"] == changed["revision_id"]
    assert seen["document"] != draft["document"]

    base["revision_id"] = seen["revision_id"]
    await read(agent, "undo_plan_change", **on(base, revision_id=changed["revision_id"]))
    after = await read(agent, "get_plan", plan_id=draft["plan_id"])
    assert (after["document"], after["followed"]) == (draft["document"], False)
    listed_changes = await read(agent, "list_plan_changes", plan_id=draft["plan_id"])
    assert len(listed_changes["changes"]) == 3

    assert await in_app(ada, plan["id"]) == before
    assert len(await history_of(ada, plan["id"])) == 1
    assert (await read(agent, "get_plan"))["plan_id"] == plan["id"]


async def test_a_new_plan_to_follow_names_the_one_it_replaces(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    answer = await read(
        agent, "create_plan", document=plan_document(name="New"), reason=WHY, make_active=True
    )

    assert answer["active"] is True
    assert answer["no_longer_followed"] == {
        "plan_id": plan["id"],
        "name": {"user_text": "Test plan"},
    }
    assert (await in_app(ada, answer["plan_id"]))["is_active"] is True
    assert (await in_app(ada, plan["id"]))["is_active"] is False
    assert (await in_app(ada, plan["id"]))["document"] == plan["document"]


async def test_the_same_plan_is_not_made_twice(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """Without ids, each call would make new ones: the plans are the same all the same."""
    document: dict[str, Any] = {
        "name": "Bare",
        "schedule": "rotation",
        "workouts": [{"name": "Day", "sections": [{"items": [exercise(SQUAT)]}]}],
    }
    agent = await connect(ada)
    first = await read(agent, "create_plan", document=document, reason=WHY)

    again = await read(agent, "create_plan", document=document, reason=WHY)
    changed = document | {"notes": "Another one"}
    other = await read(agent, "create_plan", document=changed, reason=WHY)

    assert (first["already_there"], again["already_there"]) == (False, True)
    assert again["plan_id"] == first["plan_id"] != other["plan_id"]


async def test_a_workout_as_the_guide_describes_it_is_saved_whole(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """A warm-up section with exercises the person keeps, lighter sets before the first heavy lift,
    and supersets: sent without ids, it is stored whole and given back to the app. Lighter sets in
    a superset are refused, as the guide says."""
    reps = {"kind": "reps", "min": 12, "max": 12}
    warm_up: dict[str, Any] = {
        "type": "group",
        "kind": "superset",
        "rounds": 2,
        "rest_after_round_s": 30,
        "members": [
            {"exercise": "cat-cow", "target": reps},
            {"exercise": "bird-dog", "target": reps, "side": "each"},
        ],
    }
    lighter = {"enabled": True, "sets": [{"percent": 50, "reps": 8}]}
    sections = [
        {"name": "Warm-up", "items": [warm_up]},
        {"name": "Main", "items": [exercise(SQUAT, warmup=lighter)]},
    ]
    document = {
        "name": "With a warm-up",
        "schedule": "rotation",
        "workouts": [{"name": "Day", "sections": sections}],
    }

    agent = await connect(ada)

    warm_up["members"][0]["warmup"] = lighter
    assert "invalid_plan: " in await refused(agent, "create_plan", document=document, reason=WHY)
    del warm_up["members"][0]["warmup"]
    made = await read(agent, "create_plan", document=document, reason=WHY)

    [workout] = (await in_app(ada, made["plan_id"]))["document"]["workouts"]
    first, main = workout["sections"]
    [group], [squat] = first["items"], main["items"]
    assert first["name"] == "Warm-up"
    assert (group["kind"], group["rounds"], group["rest_after_round_s"]) == ("superset", 2, 30)
    assert [(m["exercise"], m["side"]) for m in group["members"]] == [
        ("cat-cow", None),
        ("bird-dog", "each"),
    ]
    assert squat["warmup"] == lighter


async def test_a_late_repeat_does_not_take_the_person_back(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """The person returned to their old plan. The same call, sent once more, leaves that alone."""
    plan = await followed(ada)
    agent, ada_id = await connect(ada), await user_id(ada)
    new = {"document": plan_document(name="New"), "reason": WHY, "make_active": True}
    first = await read(agent, "create_plan", **new)
    at_once = await read(agent, "create_plan", **new)
    await activate(ada, plan["id"])

    late = await read(agent, "create_plan", **new)

    assert (at_once["active"], at_once["already_there"]) == (True, True)
    assert (late["plan_id"], late["active"]) == (first["plan_id"], False)
    assert "no_longer_followed" not in late
    assert (await in_app(ada, plan["id"]))["is_active"] is True
    async with user_db(ada_id) as db:
        lines = (await db.scalars(select(AgentActivity.plan_revision_id))).all()
    assert sorted(str(id_) for id_ in lines) == sorted([first["revision_id"], "None", "None"])
    async with system_db() as db:
        made = select(func.count()).where(AuditLog.action == "agent_plan_change")
        assert await db.scalar(made) == 1


async def test_a_plan_deleted_at_the_same_moment_is_not_followed(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent, ada_id = await connect(ada), await user_id(ada)
    first = await read(agent, "create_plan", document=plan_document(), reason=WHY)

    async with user_db(ada_id) as db:
        gone = UUID(first["plan_id"])
        await db.execute(update(Plan).where(Plan.id == gone).values(archived_at=func.now()))
        call = asyncio.create_task(
            read(agent, "create_plan", document=plan_document(), reason=WHY, make_active=True)
        )
        await asyncio.sleep(0.4)  # it has come as far as it can
    answer = await call

    assert answer["plan_id"] != first["plan_id"] and answer["already_there"] is False
    async with user_db(ada_id) as db:
        active = (await db.scalars(select(Plan).where(Plan.is_active))).one()
    assert (str(active.id), active.archived_at) == (answer["plan_id"], None)


async def test_a_plan_as_it_was_read_makes_the_same_plan(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await create_plan(ada, REFERENCE)
    await activate(ada, plan["id"])
    agent = await connect(ada)
    seen = (await read(agent, "get_plan"))["document"]
    seen["name"] = "Copy"

    answer = await read(agent, "create_plan", document=seen, reason=WHY)

    made = (await in_app(ada, answer["plan_id"]))["document"]
    expected = plan["document"] | {"name": "Copy"}
    assert PlanDocument.model_validate(made) == PlanDocument.model_validate(expected)


@pytest.mark.parametrize(
    ("document", "help_"),
    [
        ({}, "name: Field required"),
        (plan_document(schedule="daily"), "schedule: "),
        (plan_document(colour="red"), "colour: Extra inputs are not permitted"),
        (plan_document(name="x" * 81), "name: "),
        ({**plan_document(), "workouts": [{"id": "a", "name": "A"}] * 2}, "Duplicate id"),
        ({**plan_document(), "workouts": [{"name": "A", "weekday": 1}] * 2}, "share a weekday"),
        ({**plan_document(), "workouts": "none"}, "workouts: "),
        ({**plan_document(), "workouts": [5]}, "workouts.0: "),
    ],
)
async def test_what_is_wrong_with_a_new_plan(
    ada: httpx2.AsyncClient, connect: Connect, document: dict[str, Any], help_: str
) -> None:
    message = await refused(await connect(ada), "create_plan", document=document, reason=WHY)

    assert "invalid_plan: " in message and help_ in message
    assert (await saved(await user_id(ada)))["plans"] == 0


# --- A new exercise -------------------------------------------------------------------------


async def test_an_exercise_the_library_has_is_pointed_at(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent, ada_id = await connect(ada), await user_id(ada)

    message = await refused(agent, "create_exercise", **ODD | {"name": "landmine press"})

    assert "similar_exists: " in message and LANDMINE in message and "not_the_same_as" in message
    assert (await saved(ada_id))["exercises"] == 0


async def test_an_exercise_of_ones_own(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    details = {
        "name": "  My odd lift ",
        "primary_muscles": ["Chest"],
        "secondary_muscles": ["triceps"],
        "one_sided": True,
        "other_names": ["Odd one"],
        "instructions": [{"user_text": "Lift oddly"}],
        "cues": ["Breathe"],
    }

    answer = await read(agent, "create_exercise", **ODD | details)

    made = (await ada.get(f"/api/v1/exercises/{answer['slug']}")).json()
    assert answer["name"] == {"user_text": "My odd lift"}
    assert (made["name"], made["is_custom"]) == ("My odd lift", True)
    assert (made["primary_muscles"], made["secondary_muscles"]) == (["chest"], ["triceps"])
    assert (made["is_unilateral"], made["aliases"]) == (True, ["Odd one"])
    assert (made["instructions"], made["cues"]) == (["Lift oddly"], ["Breathe"])
    line = await only_line(await user_id(ada))
    assert (line.tool, line.ok) == ("create_exercise", True)


async def test_a_similar_exercise_can_be_made_on_purpose(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    wanted = ODD | {"name": "landmine press"}
    message = await refused(agent, "create_exercise", **wanted)
    similar = message.split("similar_exists: ")[1].split(": ")[1].split(". ")[0].split(", ")

    some = await refused(agent, "create_exercise", **wanted, not_the_same_as=["plank"])
    made = await read(agent, "create_exercise", **wanted, not_the_same_as=similar)
    again = await refused(agent, "create_exercise", **wanted, not_the_same_as=similar)

    assert LANDMINE in similar and "similar_exists: " in some
    assert made["slug"] in again


async def test_the_similar_ones_are_the_persons_own_too_but_nobody_elses(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    others = await own_exercise(ben)
    agent = await connect(ada)

    answer = await read(agent, "create_exercise", **ODD)
    again = await refused(agent, "create_exercise", **ODD | {"name": "MY ODD LIFT"})

    assert answer["slug"] in again and others not in again


@pytest.mark.parametrize(
    ("changes", "help_"),
    [
        ({"primary_muscles": ["pecs"]}, "unknown_muscle: "),
        ({"secondary_muscles": ["chest", "pecs"]}, "unknown_muscle: "),
        ({"equipment": "gizmo"}, "unknown_equipment: "),
        ({"primary_muscles": []}, "primary_muscles"),
        ({"name": "?!"}, "name"),
        ({"name": "x" * 201}, "name"),
        ({"cues": ["x"] * 31}, "cues"),
        ({"cues": ["x" * 201]}, "cues"),
        ({"measure": "furlongs"}, "measure"),
    ],
)
async def test_what_is_wrong_with_a_new_exercise(
    ada: httpx2.AsyncClient, connect: Connect, changes: dict[str, Any], help_: str
) -> None:
    message = await refused(await connect(ada), "create_exercise", **ODD | changes)

    assert help_ in message and "pecs" not in message and "gizmo" not in message
    assert (await saved(await user_id(ada)))["exercises"] == 0


# --- The plan they follow -------------------------------------------------------------------


async def who_is_followed(http: httpx2.AsyncClient, connect: Connect) -> str | None:
    profile = await read(await connect(http), "get_profile")
    found: str | None = profile.get("active_plan_id")
    return found


async def test_a_plan_that_is_there_becomes_the_followed_one(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """What went wrong with a real agent: it saved the plan, the person then said they want to
    follow it, and no tool could do that."""
    agent = await connect(ada)
    made = await read(agent, "create_plan", document=plan_document(name="New"), reason=WHY)
    assert made["active"] is False

    answer = await read(agent, "follow_plan", plan_id=made["plan_id"], instead_of="none")

    assert answer == {
        "plan_id": made["plan_id"],
        "name": {"user_text": "New"},
        "already_followed": False,
    }
    assert await who_is_followed(ada, connect) == made["plan_id"]


async def test_following_another_plan_keeps_the_one_before(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    old = await followed(ada)
    new = await create_plan(ada, plan_document(name="New"))
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)

    answer = await read(agent, "follow_plan", plan_id=new["id"], instead_of=old["id"])

    assert answer["no_longer_followed"] == {
        "plan_id": old["id"],
        "name": {"user_text": "Test plan"},
    }
    now, then = await in_app(ada, new["id"]), await in_app(ada, old["id"])
    assert (now["is_active"], then["is_active"]) == (True, False)
    assert now["followed_since"] is not None
    assert (now["document"], then["document"]) == (new["document"], old["document"])
    assert await saved(ada_id) == before
    line = await only_line(ada_id)
    assert (line.tool, line.ok, line.plan_revision_id) == ("follow_plan", True, None)
    async with system_db() as db:
        entries = await db.scalars(select(AuditLog).where(AuditLog.action == "agent_plan_change"))
        [entry] = entries.all()
    assert entry.actor_user_id == ada_id
    assert entry.meta == {"plan_id": new["id"], "followed": "yes"}


async def test_following_the_same_plan_again_changes_nothing(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    old = await followed(ada)
    new = await create_plan(ada, plan_document(name="New"))
    agent = await connect(ada)
    arguments = {"plan_id": new["id"], "instead_of": old["id"]}
    await read(agent, "follow_plan", **arguments)
    since = (await in_app(ada, new["id"]))["followed_since"]

    again = await read(agent, "follow_plan", **arguments)

    assert again["already_followed"] is True
    assert "no_longer_followed" not in again
    assert (await in_app(ada, new["id"]))["followed_since"] == since
    async with system_db() as db:
        made = select(func.count()).where(AuditLog.action == "agent_plan_change")
        assert await db.scalar(made) == 1


@pytest.mark.parametrize("instead_of", ["other", "none", ORDER])
async def test_the_choice_of_the_person_meanwhile_stays(
    ada: httpx2.AsyncClient, connect: Connect, instead_of: str
) -> None:
    """They chose another plan in the app since the agent looked, or this is an old call."""
    chosen = await followed(ada)
    other, wanted = (
        await create_plan(ada, plan_document(name="Other")),
        await create_plan(ada, plan_document(name="Wanted")),
    )
    agent = await connect(ada)
    base = other["id"] if instead_of == "other" else instead_of

    message = await refused(agent, "follow_plan", plan_id=wanted["id"], instead_of=base)

    assert "other_plan_followed: " in message and "get_profile" in message
    assert ORDER not in message
    assert (await in_app(ada, chosen["id"]))["is_active"] is True


async def test_only_a_plan_of_their_own_can_be_followed(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    mine, others = await followed(ada), await create_plan(ben, plan_document())
    archived = await create_plan(ada, plan_document(name="Old"))
    await ada.delete(f"/api/v1/plans/{archived['id']}")
    agent = await connect(ada)

    said = {
        await refused(agent, "follow_plan", plan_id=plan_id, instead_of=mine["id"])
        for plan_id in (others["id"], archived["id"], str(uuid4()), ORDER)
    }

    [message] = said
    assert "plan_not_found: " in message and ORDER not in message
    assert (await in_app(ada, mine["id"]))["is_active"] is True
    assert (await in_app(ben, others["id"]))["is_active"] is False


async def test_following_needs_the_permission_to_edit(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await create_plan(ada, plan_document())
    agent = await connect(ada, ["history:read", "workouts:write"])

    message = await refused(agent, "follow_plan", plan_id=plan["id"], instead_of="none")

    assert "missing_permission: " in message
    assert (await in_app(ada, plan["id"]))["is_active"] is False


async def test_a_failure_while_answering_follows_nothing(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    plan = await create_plan(ada, plan_document())
    agent = await connect(ada)

    def broken(**_: Any) -> None:
        raise RuntimeError("no answer")

    monkeypatch.setattr(tools_plan, "PlanFollowed", broken)
    message = await refused(agent, "follow_plan", plan_id=plan["id"], instead_of="none")

    assert "internal_error: " in message
    assert (await in_app(ada, plan["id"]))["is_active"] is False


async def test_how_often_agents_can_choose_the_plan(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each choice stays in the security log for good."""
    monkeypatch.setattr(tools_plan, "MOST_CHANGES_A_DAY", 2)
    one, two = (
        await create_plan(ada, plan_document(name="One")),
        await create_plan(ada, plan_document(name="Two")),
    )
    agent = await connect(ada)
    await read(agent, "follow_plan", plan_id=one["id"], instead_of="none")
    await read(agent, "follow_plan", plan_id=two["id"], instead_of=one["id"])

    message = await refused(agent, "follow_plan", plan_id=one["id"], instead_of=two["id"])

    assert "too_many_changes: " in message
    assert (await in_app(ada, two["id"]))["is_active"] is True
    await activate(ada, one["id"])  # the person can go on


async def test_two_agents_choosing_at_the_same_moment(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    now = await followed(ada)
    one, two = (
        await create_plan(ada, plan_document(name="One")),
        await create_plan(ada, plan_document(name="Two")),
    )
    first, second = await connect(ada), await connect(ada)

    answers = await asyncio.gather(
        first.call("follow_plan", plan_id=one["id"], instead_of=now["id"]),
        second.call("follow_plan", plan_id=two["id"], instead_of=now["id"]),
    )

    assert sorted(answer.get("isError", False) for answer in answers) == [False, True]
    [lost] = [answer for answer in answers if answer.get("isError")]
    assert "other_plan_followed: " in lost["content"][0]["text"]


# --- Whose plan -----------------------------------------------------------------------------


@pytest.mark.parametrize("tool", ["change_plan", "swap_exercise", "undo_plan_change"])
async def test_a_plan_that_is_not_there_or_not_theirs(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect, tool: str
) -> None:
    others, archived = await changed_once(ben), await changed_once(ada)
    await ada.delete(f"/api/v1/plans/{archived['id']}")
    agent = await connect(ada)
    before = await in_app(ben, others["id"]), await history_of(ben, others["id"])

    said = {
        await refused(agent, tool, **CALLS[tool](others) | {"plan_id": plan["id"]} | base)
        for plan in (others, archived, {"id": str(uuid4())}, {"id": ORDER})
        for base in ({}, {"base_revision_id": str(uuid4())}, {"base_revision_id": ORDER})
    }

    [message] = said
    assert "plan_not_found: " in message and ORDER not in message
    assert (await in_app(ben, others["id"]), await history_of(ben, others["id"])) == before


async def test_another_persons_revision_as_the_base(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    plan, others = await followed(ada), await followed(ben)
    agent = await connect(ada)

    said = {
        await refused(agent, "change_plan", **on(plan, ops=RENAME) | {"base_revision_id": base})
        for base in (others["revision_id"], str(uuid4()), ORDER)
    }

    [message] = said
    assert "stale_plan: " in message


@every_tool
async def test_only_with_the_permission_to_edit(
    ada: httpx2.AsyncClient, connect: Connect, tool: str
) -> None:
    plan = await changed_once(ada)
    agent, ada_id = await connect(ada, ["history:read", "workouts:write"]), await user_id(ada)
    before = await saved(ada_id)

    message = await refused(agent, tool, **CALLS[tool](plan))

    assert "missing_permission: " in message and "Edit plans" in message
    assert await saved(ada_id) == before


# --- Words and logs -------------------------------------------------------------------------


async def test_whatever_somebody_wrote_is_marked(ada: httpx2.AsyncClient, connect: Connect) -> None:
    own = await own_exercise(ada, name=ORDER)
    document = plan_document(name=ORDER)
    document["workouts"][0]["name"] = ORDER
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = :name"), {"name": ORDER})
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = :name"), {"name": ORDER})
    target = {"kind": "reps", "min": 5, "max": 5}
    new = {"type": "exercise", "id": ORDER, "exercise": own, "sets": [{"target": target}]}
    ops = [{"op": "insert", "parent_id": "a-main", "index": 0, "entity": new}]

    changed = await read(agent, "change_plan", **on(plan, ops=ops, reason=ORDER))
    base = {"id": plan["id"], "revision_id": changed["revision_id"]}
    more = [{"op": "update", "id": ORDER, "fields": {"cues": ORDER}}]
    second = await read(agent, "change_plan", **on(base, ops=more, reason=ORDER))
    base["revision_id"] = second["revision_id"]
    answers = [
        changed,
        await read(agent, "undo_plan_change", **on(base, revision_id=changed["revision_id"])),
        await read(agent, "list_plan_changes", plan_id=plan["id"]),
        await read(agent, "create_plan", document={**document, "notes": "x"}, **{"reason": ORDER}),
        await read(
            agent,
            "create_plan",
            document={**document, "notes": "y"},
            reason=ORDER,
            make_active=True,
        ),
        await read(
            agent, "create_exercise", **ODD | {"name": f"{ORDER} odd"}, not_the_same_as=[own]
        ),
    ]

    for answer in answers:
        said = [marked for value, marked in strings(answer) if ORDER in value]
        assert all(said), answer
    assert sum(ORDER in json.dumps(answer) for answer in answers) >= 5


async def test_nothing_that_was_sent_is_logged(
    ada: httpx2.AsyncClient, connect: Connect, caplog: pytest.LogCaptureFixture
) -> None:
    plan = await changed_once(ada)
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(text("UPDATE oauth_clients SET name = 'secret words'"))
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    secret = "secret words"
    rename = [{"op": "update", "id": "day-a", "fields": {"name": secret}}]
    bad = [{"op": "update", "id": "day-a", "fields": {secret: secret}}]
    await refused(agent, "change_plan", **on(plan, ops=bad, reason=secret))
    await refused(agent, "change_plan", **on(plan, ops=[{"op": secret}], reason=secret))
    await refused(agent, "swap_exercise", **on(plan, item_id=secret, new_slug=secret))
    await refused(agent, "change_plan", **on(plan, ops=add(secret), reason=secret))
    await refused(agent, "create_plan", document={"name": secret}, reason=secret)
    await read(agent, "create_exercise", **ODD | {"name": secret, "reason": secret})
    await read(agent, "change_plan", **on(plan, ops=rename, reason=secret))

    ours = [r for r in caplog.records if not r.name.startswith(("httpx2", "httpcore2", "asyncio"))]
    said = "\n".join(caplog.handler.format(record) for record in ours)
    assert secret not in said
    async with user_db(await user_id(ada)) as db:
        lines = (await db.execute(text("SELECT agent_activity::text FROM agent_activity"))).all()
    assert lines and secret not in str(lines)


# --- Bounds ---------------------------------------------------------------------------------


async def test_a_plan_or_change_that_is_too_big(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    agent, ada_id = await connect(ada), await user_id(ada)
    before = await saved(ada_id)
    days = [{"name": f"Day {n}", "notes": "x" * 19_000} for n in range(9)]
    big = plan_document(schedule="rotation", workouts=days)
    grow = [
        {"op": "insert", "parent_id": "plan", "index": 0, "entity": {"id": f"d{n}", **day}}
        for n, day in enumerate(days)
    ]

    assert "plan_too_large: " in await refused(agent, "create_plan", document=big, reason=WHY)
    assert "plan_too_large: " in await refused(agent, "change_plan", **on(plan, ops=grow))
    shrink = [*grow, *({"op": "delete", "id": f"d{n}"} for n in range(9)), *RENAME]
    assert "plan_too_large: " in await refused(agent, "change_plan", **on(plan, ops=shrink))
    too_many = await refused(agent, "change_plan", **on(plan, ops=SLOWER * 501))
    assert "500" in too_many
    assert await saved(ada_id) == before


async def slowest_gap(work: Awaitable[Any]) -> float:
    """The longest that nothing else could run meanwhile: one process serves everybody."""
    gaps, done = [0.0], asyncio.Event()

    async def tick() -> None:
        while not done.is_set():
            before = time.perf_counter()
            await asyncio.sleep(0.005)
            gaps.append(time.perf_counter() - before)

    ticking = asyncio.create_task(tick())
    await work
    done.set()
    await ticking
    return max(gaps)


async def test_no_call_stops_everyone_else(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """The most that can be asked for, small as it is to send."""
    steps = [{"until_week": 1, "percent": 50}] * 3000
    plan = await create_plan(ada, plan_document(ramp_up=steps))
    agent = await connect(ada)
    small = [{"op": "update", "id": "day-a", "fields": {"name": f"D{n}"}} for n in range(499)]

    def inserting(sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
        big = {"id": "big", "name": "Big", "sections": sections}
        return [{"op": "insert", "parent_id": "plan", "index": 0, "entity": big}, *small]

    cut_texts = [f"{n:05}{'x' * 25}…" for n in range(20_000)]
    calls = {
        "many made ids": inserting([{}] * 20_000),
        "many small parts": inserting([{"id": f"{n:x}"} for n in range(5_500)]),
        "many cut texts": [{"op": "update", "id": "day-a", "fields": {"notes": cut_texts}}],
        "many workouts": [
            {
                "op": "insert",
                "parent_id": "plan",
                "index": 0,
                "entity": {"id": f"w{n}", "name": "W"},
            }
            for n in range(500)
        ],
    }

    for name, ops in calls.items():
        took = await slowest_gap(agent.call("change_plan", **on(plan, ops=ops)))
        assert took < 1.5, (name, took)
        plan = {"id": plan["id"], "revision_id": (await in_app(ada, plan["id"]))["revision_id"]}


async def test_a_new_plan_stops_nobody_else(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    many = plan_document(workouts=[{"id": "a", "name": "A", "sections": [{}] * 40_000}])

    took = await slowest_gap(agent.call("create_plan", document=many, reason=WHY))

    assert took < 1.5
    assert (await saved(await user_id(ada)))["plans"] == 0


async def test_a_big_plan_of_the_person_can_still_be_changed(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    days = [{"id": f"d{n}", "name": f"Day {n}", "notes": "x" * 19_000} for n in range(9)]
    plan = await create_plan(ada, plan_document(schedule="rotation", workouts=days))
    agent = await connect(ada)

    smaller = [{"op": "update", "id": "d0", "fields": {"notes": "short"}}]
    answer = await read(agent, "change_plan", **on(plan, ops=smaller))
    base = {"id": plan["id"], "revision_id": answer["revision_id"]}
    bigger = [{"op": "update", "id": "d0", "fields": {"notes": "x" * 19_000}}]

    assert "plan_too_large: " in await refused(agent, "change_plan", **on(base, ops=bigger))


async def test_how_much_agents_can_make(
    ada: httpx2.AsyncClient,
    ben: httpx2.AsyncClient,
    connect: Connect,
    monkeypatch: pytest.MonkeyPatch,
    owner_engine: AsyncEngine,
) -> None:
    """Each plan, change and exercise stays on the disk for good."""
    assert (tools_plan.MOST_PLANS, tools_plan.MOST_CHANGES_A_DAY) == (50, 100)
    assert tools_plan.MOST_EXERCISES == 200
    monkeypatch.setattr(tools_plan, "MOST_PLANS", 2)
    monkeypatch.setattr(tools_plan, "MOST_EXERCISES", 1)
    plan = await followed(ada)
    agent, other = await connect(ada), await connect(ben)

    second = await read(agent, "create_plan", document=plan_document(name="2"), reason=WHY)
    third = {"document": plan_document(name="3"), "reason": WHY}
    assert "too_many_plans: " in await refused(agent, "create_plan", **third)
    await ada.delete(f"/api/v1/plans/{second['plan_id']}")
    await read(agent, "create_plan", **third)

    await read(agent, "create_exercise", **ODD)
    another = ODD | {"name": "Quite another"}
    assert "too_many_exercises: " in await refused(agent, "create_exercise", **another)

    monkeypatch.setattr(tools_plan, "MOST_CHANGES_A_DAY", 3)
    changed = await read(agent, "change_plan", **on(plan, ops=SLOWER))  # the third by an agent
    base = {"id": plan["id"], "revision_id": changed["revision_id"]}
    for tool in ("change_plan", "swap_exercise", "undo_plan_change", "create_plan"):
        message = await refused(agent, tool, **CALLS[tool](base))
        assert "too_many_changes: " in message
    now = await app_change(ada, plan["id"], RENAME)  # the person can go on
    await read(other, "create_exercise", **ODD)  # and so can everyone else
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE plan_revisions SET created_at = created_at - interval '25 hours'")
        )
    await read(agent, "undo_plan_change", **on(now, revision_id=now["revision_id"]))


async def test_the_longest_answers_fit(ada: httpx2.AsyncClient, connect: Connect) -> None:
    long = "😀" * 200
    slugs = [await own_exercise(ada, name=f"{n}{long[1:]}") for n in range(8)]
    target = {"kind": "reps", "min": 5, "max": 5}
    group = {
        "type": "group",
        "kind": "circuit",
        "rounds": 3,
        "rest_after_round_s": 60,
        "members": [{"exercise": slug, "target": target} for slug in slugs],
    }
    workouts = [
        {"id": f"{n}{'😀' * 40}", "name": "😀" * 80, "sections": [{"id": f"s{n}"}]}
        for n in range(150)
    ]
    agent = await connect(ada)
    made = await wire(
        agent,
        "create_plan",
        document=plan_document(name="😀" * 80, schedule="rotation", workouts=workouts),
        reason=LONG_WHY,
        make_active=True,
    )
    base = {"id": made["plan_id"], "revision_id": made["revision_id"]}
    ops = [{"op": "insert", "parent_id": f"s{n}", "index": 0, "entity": group} for n in range(20)]

    changed = await wire(agent, "change_plan", **on(base, ops=ops, reason=LONG_WHY))
    base["revision_id"] = changed["revision_id"]
    again = [{"op": "delete", "id": f"s{n}"} for n in range(20)]
    last = await wire(agent, "change_plan", **on(base, ops=again, reason=LONG_WHY))
    base["revision_id"] = last["revision_id"]
    asked = await wire(agent, "undo_plan_change", **on(base, revision_id=changed["revision_id"]))
    listed = await wire(agent, "list_plan_changes", plan_id=base["id"], limit=20)

    assert "cut" in made and "cut" in changed
    assert asked["done"] is False and asked["changed_again"]
    assert listed["changes"]


# --- What changed, in the list ----------------------------------------------------------------


async def test_the_list_says_what_each_change_did(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    plan = await changed_once(ada)
    agent = await connect(ada)
    await read(agent, "swap_exercise", **on(plan, item_id="a-squat", new_slug=ROW))

    swap, rename, made = (await read(agent, "list_plan_changes", plan_id=plan["id"]))["changes"]
    assert plain(rename["what_changed"]) == ["Legs: Renamed from Day A"]
    assert plain(swap["what_changed"]) == ["Legs: Barbell Squat swapped for One-Arm Dumbbell Row"]
    assert "what_changed" not in made

    async with owner_engine.begin() as conn:
        await conn.execute(text("UPDATE plan_revisions SET summary = NULL"))
    old = (await read(agent, "list_plan_changes", plan_id=plan["id"]))["changes"]
    assert all("what_changed" not in change for change in old)


async def test_the_list_takes_as_many_queries_however_long(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    agent = await connect(ada)
    await read(agent, "get_profile")  # the first call also notes that the connection is in use
    counts = []
    for _ in range(2):
        for n in range(5):
            slug = (SQUAT, ROW, "plank")[n % 3]
            ops = [{"op": "update", "id": "a-row", "fields": {"exercise": slug, "cues": f"{n}"}}]
            await app_change(ada, plan["id"], ops)
        with counted_queries() as statements:
            await wire(agent, "list_plan_changes", plan_id=plan["id"], limit=20)
        counts.append(len(statements))

    assert counts[0] == counts[1]


# --- What agents are told ---------------------------------------------------------------------


async def test_the_descriptions_say_what_matters(ada: httpx2.AsyncClient, connect: Connect) -> None:
    answer = await (await connect(ada)).send("tools/list")
    tools = {tool["name"]: tool for tool in answer.json()["result"]["tools"]}

    assert "make_active" in tools["create_plan"]["description"]
    assert "replaces" in tools["create_plan"]["description"]
    assert "followed" in tools["get_plan"]["description"]
    assert "get_active_plan" not in answer.text
    for name in ("create_plan", "change_plan"):
        assert "user_text" in tools[name]["description"], name
    document = tools["create_plan"]["inputSchema"]["properties"]["document"]
    workout = document["properties"]["workouts"]["items"]
    item = workout["properties"]["sections"]["items"]["properties"]["items"]["items"]
    assert "$ref" not in json.dumps(document)
    assert "id" in workout["properties"] and "id" not in workout["required"]
    assert {kind["properties"]["type"]["const"] for kind in item["oneOf"]} == {"exercise", "group"}
    ops = tools["change_plan"]["inputSchema"]["properties"]["ops"]["items"]["oneOf"]
    assert {op["properties"]["op"]["const"] for op in ops} == {"insert", "update", "delete", "move"}
    for name in CALLS:
        assert "reason" in tools[name]["inputSchema"]["required"], name
    assert len(answer.content) < MOST_BYTES
