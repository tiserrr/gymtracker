"""The closed list of tools. A new one has to be added here on purpose, with the permission it
needs."""

from typing import Any
from uuid import UUID

import httpx2
import pytest
from sqlalchemy import select, update

from conftest import ConnectAgent as Connect
from conftest import SignedInClient
from gymtracker.db.engine import system_db, user_db
from gymtracker.mcp_server import server as mcp_server
from gymtracker.mcp_server.activity import AgentActivity
from gymtracker.oauth.models import AgentConnection
from mcp_support import NEW, OLD, error_text

READ = "history:read"
EDIT = "plans:write"
LOG = "workouts:write"
TOOLS = {
    "get_profile": READ,
    "get_coaching_guide": READ,
    "search_exercises": READ,
    "get_exercise": READ,
    "get_plan": READ,
    "get_workout_history": READ,
    "get_exercise_progress": READ,
    "list_plan_changes": READ,
    "create_plan": EDIT,
    "change_plan": EDIT,
    "swap_exercise": EDIT,
    "undo_plan_change": EDIT,
    "follow_plan": EDIT,
    "create_exercise": EDIT,
    "update_about_you": EDIT,
    "log_workout": LOG,
}
READS = {"readOnlyHint": True, "openWorldHint": False}
# Idempotent: the same call again does nothing more (`test_a_call_sent_again_does_nothing_more`).
CHANGES = {
    "readOnlyHint": False,
    "destructiveHint": True,
    "idempotentHint": True,
    "openWorldHint": False,
}
ANNOTATIONS = {
    **dict.fromkeys(TOOLS, CHANGES),
    **{name: READS for name, scope in TOOLS.items() if scope == READ},
    "create_exercise": CHANGES | {"destructiveHint": False},  # it only adds
    "log_workout": CHANGES | {"destructiveHint": False},
}
PLAN = {"plan_id": "none", "base_revision_id": "none", "reason": "Test"}
ARGUMENTS: dict[str, dict[str, Any]] = {
    "get_exercise": {"slug": "plank"},
    "get_exercise_progress": {"slug": "plank"},
    "list_plan_changes": {"plan_id": "none"},
    "create_plan": {"document": {}, "reason": "Test"},
    "change_plan": {**PLAN, "ops": [{"op": "delete", "id": "none"}]},
    "swap_exercise": {**PLAN, "item_id": "none", "new_slug": "plank"},
    "undo_plan_change": {**PLAN, "revision_id": "none"},
    "follow_plan": {"plan_id": "none", "instead_of": "none"},
    "create_exercise": {
        "name": "Odd",
        "equipment": "other",
        "body_region": "upper",
        "measure": "reps",
        "primary_muscles": ["chest"],
        "reason": "Test",
    },
    "update_about_you": {"answers": [{"topic": "goal", "text": "Test", "version": "none"}]},
    "log_workout": {
        "date": "2026-12-07",
        "workout_name": "Odd",
        "items": [{"slug": "plank", "sets": [{"seconds": 40}]}],
        "reason": "Test",
    },
}


@pytest.fixture
def app(agents_app: Any) -> Any:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.mark.parametrize("version", [OLD, NEW])
async def test_these_tools_and_no_others(
    ada: httpx2.AsyncClient, connect: Connect, version: str
) -> None:
    answer = await (await connect(ada, version=version)).send("tools/list")

    tools = {tool["name"]: tool for tool in answer.json()["result"]["tools"]}
    ours = {name: tool for name, tool in tools.items() if not name.startswith("probe_")}
    assert set(ours) == set(TOOLS)
    for name, tool in ours.items():
        assert tool["annotations"] == ANNOTATIONS[name], name
        assert len(tool["description"]) > 80, name
        assert tool["outputSchema"]["type"] == "object", name
        for argument, schema in tool["inputSchema"].get("properties", {}).items():
            assert schema.get("description"), (name, argument)


def test_the_tests_own_tools_are_not_in_production() -> None:
    added = [add.__name__ for add in mcp_server.TOOLS]
    assert added == ["add_read_tools", "add_about_tools", "add_plan_tools", "add_log_tools"]


@pytest.mark.parametrize(("tool", "scope"), TOOLS.items())
async def test_each_needs_its_permission(
    ada: httpx2.AsyncClient, connect: Connect, tool: str, scope: str
) -> None:
    agent = await connect(ada)
    others = [s for s in ("history:read", "plans:write", "workouts:write") if s != scope]
    async with system_db() as db:
        await db.execute(update(AgentConnection).values(scopes=others))

    message = error_text(await agent.call(tool, **ARGUMENTS.get(tool, {})))

    assert "missing_permission: " in message
    ada_id = UUID((await ada.get("/api/v1/auth/me")).json()["id"])
    async with user_db(ada_id) as db:
        line = (await db.scalars(select(AgentActivity))).one()
    assert (line.tool, line.error_code) == (tool, "missing_permission")
