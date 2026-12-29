"""The MCP server: how the library is set up, and the way in to it.

The library does the protocol, for agents of the 2026-07-28 revision and older ones. Stateless and
with plain JSON answers: no sessions and no open streams, so access that is taken away is gone at
the next request, and nothing holds a connection to the server.
"""

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from mcp.server import MCPServer
from mcp.server.auth.routes import create_protected_resource_routes
from mcp.server.auth.settings import AuthSettings
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import ClientDisconnect
from starlette.routing import Route
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from gymtracker.body_limit import MAX_BODY_BYTES
from gymtracker.config import Settings
from gymtracker.errors import MCP_PATH, log_refusal
from gymtracker.mcp_server.auth import CheckedAtTheDoor, Door, calling
from gymtracker.mcp_server.tools_about import add_about_tools
from gymtracker.mcp_server.tools_log import add_log_tools
from gymtracker.mcp_server.tools_plan import add_plan_tools
from gymtracker.mcp_server.tools_read import add_read_tools
from gymtracker.oauth.metadata import issuer_of
from gymtracker.oauth.scopes import OFFERED

INSTRUCTIONS = (Path(__file__).parent / "instructions.md").read_text("utf-8")

# Each adds its tools to a new server. The closed list of them: `tests/mcp/test_inventory.py`.
TOOLS: tuple[Callable[[MCPServer[Any]], None], ...] = (
    add_read_tools,
    add_about_tools,
    add_plan_tools,
    add_log_tools,
)

BODY_TIMEOUT_S = 10.0

# Answers the library gives by itself, and does not say why in a way we could log.
_REFUSED = {421: "foreign_host", 403: "foreign_origin"}


def _auth_settings(settings: Settings) -> AuthSettings:
    return AuthSettings.model_validate(
        {
            "issuer_url": issuer_of(settings),
            "resource_server_url": settings.mcp_resource_url,
            "scopes_supported": [scope.value for scope in OFFERED],
            # None is needed to come in: each tool asks for its own (`tool_call`).
            "required_scopes": [],
            # A second check: the library's own is looser than ours at the door.
            "validate_token_resource": True,
        }
    )


def _new_server(settings: Settings) -> MCPServer[Any]:
    server: MCPServer[Any] = MCPServer(
        name="GymTracker",
        instructions=INSTRUCTIONS,
        auth=_auth_settings(settings),
        token_verifier=CheckedAtTheDoor(),
        log_level=None,  # otherwise it sets up logging for the whole process
        subscriptions=False,  # a stream that stays open, also after its token has run out
    )
    for add_tools in TOOLS:
        add_tools(server)
    return server


async def _all_of(request: Request, receive: Receive) -> Receive:
    """Wait for the whole request, then hand it on in one piece.

    The token is checked after that. Otherwise someone could open requests while they have access,
    and finish them long after it was taken away.
    """
    try:
        async with asyncio.timeout(BODY_TIMEOUT_S):
            body = await request.body()
    except TimeoutError:
        raise HTTPException(408) from None
    except ClientDisconnect:
        raise HTTPException(400) from None
    handed_on = False

    async def receive_again() -> Message:
        nonlocal handed_on
        if handed_on:
            return await receive()
        handed_on = True
        return {"type": "http.request", "body": body, "more_body": False}

    return receive_again


class McpEndpoint:
    """Answers `/mcp`. The library works once per start, so each start builds a new server."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._library: ASGIApp | None = None
        self._door = Door()

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        server = _new_server(self._settings)
        library = server.streamable_http_app(
            streamable_http_path=MCP_PATH,
            stateless_http=True,
            json_response=True,
            max_request_body_size=MAX_BODY_BYTES,
            # No origin is allowed: agents are programs, and no web page has a reason to call.
            transport_security=TransportSecuritySettings(
                allowed_hosts=[urlsplit(self._settings.public_url).netloc]
            ),
        )
        self._door = Door()
        async with server.session_manager.run():
            self._library = library
            try:
                yield
            finally:
                self._library = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if self._library is None:
            raise RuntimeError("the MCP server is not running")
        request = Request(scope, receive)
        if "authorization" in request.headers:
            receive = await _all_of(request, receive)
        caller = await self._door.check(request)

        async def watching_send(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] in _REFUSED:
                log_refusal(request, _REFUSED[message["status"]])
            await send(message)

        # A copy, because the library writes itself into it. Without cookies: a tool can never
        # come to depend on who is signed in to the browser.
        headers = [(name, value) for name, value in scope["headers"] if name != b"cookie"]
        with calling(caller):
            await self._library({**scope, "headers": headers}, receive, watching_send)


def mcp_routes(settings: Settings, endpoint: McpEndpoint) -> list[Route]:
    """`/mcp`, and the public document that says who gives tokens for it (RFC 9728)."""
    auth = _auth_settings(settings)
    assert auth.resource_server_url is not None
    return [
        Route(MCP_PATH, endpoint, methods=["GET", "POST", "DELETE"]),
        *create_protected_resource_routes(
            auth.resource_server_url, [auth.issuer_url], auth.scopes_supported
        ),
    ]
