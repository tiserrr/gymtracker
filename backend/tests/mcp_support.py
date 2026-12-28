"""Raw calls to the MCP server, as agents of both generations make them, and tools to call.

No client library: what goes over the wire is written out, so a test does not only show that the
`mcp` package understands itself. The tools here are for testing the server itself; the real ones
are in `mcp_server/tools_read.py`.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

import httpx2
from fastapi import FastAPI
from mcp.server import MCPServer
from sqlalchemy import select, text

from gymtracker.errors import ApiError
from gymtracker.mcp_server.auth import current_grant
from gymtracker.mcp_server.calls import tool_call
from gymtracker.mcp_server.results import tool_error, user_text
from gymtracker.oauth.scopes import Scope
from gymtracker.users.models import UserSettings

MCP = "/mcp"
RESOURCE_DOCUMENT = "/.well-known/oauth-protected-resource/mcp"
OLD, NEW = "2025-11-25", "2026-07-28"
PRIVATE = "knee hurts since the fall"  # free text that must never leave the answer


def add_probes(server: MCPServer) -> None:
    """The tools of the tests. `probe_` so that nobody takes them for real ones."""

    @server.tool()
    async def probe_whoami() -> dict[str, str]:
        async with tool_call("probe_whoami", Scope.HISTORY_READ) as call:
            settings = (await call.db.scalars(select(UserSettings))).all()
            return {
                "user": str(call.grant.user_id),
                "connection": str(call.grant.connection_id),
                "rows": ",".join(str(row.user_id) for row in settings),
            }

    @server.tool()
    async def probe_echo(note: str) -> dict[str, Any]:
        async with tool_call("probe_echo", Scope.HISTORY_READ):
            return {"note": user_text(note)}

    @server.tool()
    async def probe_write(fail: str = "", session: str = "") -> str:
        """Changes the person's units, then maybe fails."""
        async with tool_call("probe_write", Scope.PLANS_WRITE) as call:
            await call.db.execute(text("UPDATE user_settings SET units = 'lb'"))
            if session:
                call.session_id = UUID(session)
            if fail == "api":
                raise ApiError("plan_not_found", 404, {"name": PRIVATE})
            if fail == "tool":
                raise tool_error("stale_plan", "Read the plan again.")
            if fail == "crash":
                raise RuntimeError(PRIVATE)
            if fail == "database":
                await call.db.execute(text("SELECT 1 / 0"))
            return "changed"

    @server.tool()
    async def probe_slow() -> str:
        """Changes one row of the person's, takes a while, then needs the person's own row, as
        anything that adds a row of theirs does."""
        async with tool_call("probe_slow", Scope.PLANS_WRITE) as call:
            await call.db.execute(text("UPDATE user_settings SET units = 'lb'"))
            await asyncio.sleep(0.4)
            await call.db.execute(text("SELECT 1 FROM users FOR KEY SHARE"))
            return "changed"

    @server.tool()
    async def probe_outside() -> str:
        """Fails without `tool_call`."""
        raise RuntimeError(f"{PRIVATE} {current_grant().user_id}")


@asynccontextmanager
async def running(app: FastAPI) -> AsyncIterator[None]:
    """The app's own start and stop. In a task of its own, because the library insists that both
    happen in the same one, and pytest runs the two halves of a fixture in two."""
    started, stop = asyncio.Event(), asyncio.Event()

    async def run() -> None:
        async with app.router.lifespan_context(app):
            started.set()
            await stop.wait()

    task = asyncio.create_task(run())
    waiting = asyncio.create_task(started.wait())
    await asyncio.wait({task, waiting}, return_when=asyncio.FIRST_COMPLETED)
    waiting.cancel()
    try:
        if task.done():
            task.result()
        yield
    finally:
        stop.set()
        await task


class Caller:
    """An agent with a token. `version` decides which generation of MCP it speaks."""

    def __init__(self, http: httpx2.AsyncClient, token: str | None, version: str = NEW) -> None:
        self.http, self.token, self.version = http, token, version

    async def send(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        headers: dict[str, str] | None = None,
        address: str = MCP,
    ) -> httpx2.Response:
        params = dict(params or {})
        sent = {
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": self.version,
        }
        if self.token is not None:
            sent["Authorization"] = f"Bearer {self.token}"
        if self.version == NEW:
            params["_meta"] = {
                "io.modelcontextprotocol/protocolVersion": NEW,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": {"name": "Probe", "version": "1"},
            }
            sent["Mcp-Method"] = method
            if "name" in params:
                sent["Mcp-Name"] = params["name"]
        body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
        return await self.http.post(address, json=body, headers=sent | (headers or {}))

    async def call(self, tool: str, **arguments: Any) -> dict[str, Any]:
        """The result of a tool call: `isError`, `content`, `structuredContent`."""
        answer = await self.send("tools/call", {"name": tool, "arguments": arguments})
        assert answer.status_code == 200, answer.text
        result: dict[str, Any] = answer.json()["result"]
        return result


def error_text(result: dict[str, Any]) -> str:
    assert result["isError"] is True, result
    message: str = result["content"][0]["text"]
    return message
