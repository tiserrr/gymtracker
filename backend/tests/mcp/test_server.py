"""The MCP server over plain HTTP: who gets in, what is said to both generations of agents, limits,
and starting and stopping."""

import asyncio
import logging
from typing import Any
from uuid import UUID

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, update
from starlette.routing import Route
from starlette.types import Receive, Scope, Send

from conftest import ConnectAgent as Connect
from conftest import FakeClock, SignedInClient, refusals
from gymtracker.auth.tokens import new_token
from gymtracker.body_limit import MAX_BODY_BYTES
from gymtracker.config import Settings
from gymtracker.db.engine import system_db, user_db
from gymtracker.main import create_app
from gymtracker.mcp_server.server import INSTRUCTIONS, McpEndpoint
from gymtracker.oauth.metadata import METADATA_PATH
from gymtracker.oauth.models import AgentConnection, StoredToken
from gymtracker.ratelimit import RateLimiter
from gymtracker.users.delete import hard_delete_user
from mcp_support import MCP, NEW, OLD, RESOURCE_DOCUMENT, Caller, error_text
from oauth_support import ISSUER, OAUTH, RESOURCE

SCOPES = "history:read plans:write workouts:write"
CHALLENGE = f'resource_metadata="{ISSUER}{RESOURCE_DOCUMENT}", scope="{SCOPES}"'

both_generations = pytest.mark.parametrize("version", [OLD, NEW])


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


# --- Getting in -----------------------------------------------------------------------------


@both_generations
async def test_without_a_token_it_says_how_to_sign_in(
    api: httpx2.AsyncClient, version: str, caplog: pytest.LogCaptureFixture
) -> None:
    answer = await Caller(api, None, version).send("tools/list")

    assert answer.status_code == 401
    assert answer.headers["www-authenticate"] == f"Bearer {CHALLENGE}"
    assert refusals(caplog) == []  # how every agent begins


@both_generations
async def test_a_token_nobody_gave_is_refused(
    api: httpx2.AsyncClient, version: str, caplog: pytest.LogCaptureFixture
) -> None:
    answer = await Caller(api, new_token()[0], version).send("tools/list")

    assert answer.status_code == 401
    assert answer.headers["www-authenticate"] == (
        f'Bearer error="invalid_token", error_description="Authentication required", {CHALLENGE}'
    )
    assert refusals(caplog) == ["Refused: agent_token_refused at /mcp"]


async def test_get_without_a_token_also_says_how_to_sign_in(api: httpx2.AsyncClient) -> None:
    answer = await api.get(MCP)

    assert answer.status_code == 401
    assert CHALLENGE in answer.headers["www-authenticate"]


async def test_only_post_is_served(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """GET would open a stream, which we never send anything on."""
    token = (await connect(ada)).token

    for version in (OLD, NEW):
        headers = {"Authorization": f"Bearer {token}", "MCP-Protocol-Version": version}
        for method in ("GET", "DELETE"):
            answer = await ada.request(method, MCP, headers=headers)
            assert (answer.status_code, answer.headers["allow"]) == (405, "POST")


async def test_both_documents_agree(api: httpx2.AsyncClient) -> None:
    server = (await api.get(METADATA_PATH)).json()
    resource = (await api.get(RESOURCE_DOCUMENT)).json()

    # Character for character: agents compare these as text, and URL objects can add a slash.
    assert resource["resource"] == RESOURCE
    assert resource["authorization_servers"] == [ISSUER] == [server["issuer"]]
    assert resource["scopes_supported"] == SCOPES.split() == server["scopes_supported"]
    assert resource["bearer_methods_supported"] == ["header"]


async def test_a_token_for_another_server_is_refused(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    assert (await agent.send("tools/list")).status_code == 200

    # The library compares addresses loosely, so ours is a check of its own.
    for other in ("https://other.example/mcp", f"{RESOURCE}/", "HTTPS://TESTSERVER/mcp"):
        async with system_db() as db:
            await db.execute(update(StoredToken).values(resource=other))
        assert (await agent.send("tools/list")).status_code == 401, other


async def test_a_token_in_the_address_is_not_read(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)

    answer = await Caller(agent.http, None).send(
        "tools/list", address=f"{MCP}?access_token={agent.token}"
    )

    assert answer.status_code == 401


async def test_two_authorization_headers_are_refused(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    headers = [
        ("Authorization", f"Bearer {agent.token}"),
        ("Authorization", f"Bearer {new_token()[0]}"),
    ]

    assert (await agent.http.post(MCP, json={}, headers=headers)).status_code == 401


async def test_a_refresh_token_does_not_open_it(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)
    async with system_db() as db:
        await db.execute(update(StoredToken).values(kind="refresh"))

    assert (await agent.send("tools/list")).status_code == 401


async def test_the_session_cookie_is_never_read(
    ada: httpx2.AsyncClient, signed_in_client: SignedInClient, connect: Connect
) -> None:
    """A signed-in browser gets nothing, and with a token only the token counts."""
    agent = await connect(ada)
    ben = await signed_in_client("ben@example.org")
    ben_id = (await ben.get("/api/v1/auth/me")).json()["id"]

    assert (await Caller(ben, None).send("tools/list")).status_code == 401
    as_ada = await Caller(ben, agent.token).call("probe_whoami")

    assert as_ada["structuredContent"]["user"] != ben_id


async def test_the_library_and_the_tools_are_not_shown_the_cookie(
    app: FastAPI, ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = await connect(ada)
    [endpoint] = [r.endpoint for r in app.routes if isinstance(r, Route) and r.path == MCP]
    assert isinstance(endpoint, McpEndpoint)
    library = endpoint._library
    assert library is not None
    shown: list[bytes] = []

    async def watched(scope: Scope, receive: Receive, send: Send) -> None:
        shown.extend(name for name, _ in scope["headers"])
        await library(scope, receive, send)

    monkeypatch.setattr(endpoint, "_library", watched)
    answer = await agent.send("tools/list", headers={"Cookie": "a=b"})

    assert answer.status_code == 200
    assert b"authorization" in shown
    assert b"cookie" not in shown


@both_generations
async def test_access_taken_away_ends_at_the_next_call(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock, version: str
) -> None:
    agent = await connect(ada, version=version)
    await agent.call("probe_whoami")
    async with system_db() as db:
        await db.execute(update(AgentConnection).values(revoked_at=clock()))

    assert (await agent.send("tools/list")).status_code == 401


async def test_a_request_held_open_does_not_outlive_its_access(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """The token is checked when all of the request is here, not when it begins."""
    agent = await connect(ada)
    begun, go_on = asyncio.Event(), asyncio.Event()

    async def held() -> Any:
        yield b"{"
        begun.set()
        await go_on.wait()
        yield b"}"

    sending = asyncio.create_task(
        agent.http.post(MCP, content=held(), headers={"Authorization": f"Bearer {agent.token}"})
    )
    await begun.wait()
    async with system_db() as db:
        await db.execute(update(AgentConnection).values(revoked_at=func.now()))
    go_on.set()

    assert (await sending).status_code == 401


async def test_a_request_that_does_not_arrive_is_given_up(
    ada: httpx2.AsyncClient, connect: Connect, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("gymtracker.mcp_server.server.BODY_TIMEOUT_S", 0.05)
    agent = await connect(ada)

    async def never() -> Any:
        yield b"{"
        await asyncio.sleep(5)

    async with asyncio.timeout(3):
        answer = await agent.http.post(
            MCP, content=never(), headers={"Authorization": f"Bearer {agent.token}"}
        )

    assert answer.status_code == 408
    assert answer.json()["error"] == {"code": -32600, "message": "request_timeout"}


async def test_an_account_deleted_during_the_check(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    user_id = UUID((await ada.get("/api/v1/auth/me")).json()["id"])

    async with user_db(user_id) as db:
        await hard_delete_user(db, user_id, "ada@example.org")
        asking = asyncio.create_task(agent.send("tools/list"))
        await asyncio.sleep(0.3)  # it found the token, and waits to write when it was used
        assert not asking.done()

    assert (await asking).status_code == 401


async def test_a_token_runs_out_by_our_clock(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    agent = await connect(ada)
    clock.advance(minutes=59)
    assert (await agent.send("tools/list")).status_code == 200

    clock.advance(minutes=1)
    assert (await agent.send("tools/list")).status_code == 401


# --- Host and Origin ------------------------------------------------------------------------


@both_generations
async def test_a_foreign_host_or_origin_is_refused(
    ada: httpx2.AsyncClient, connect: Connect, version: str, caplog: pytest.LogCaptureFixture
) -> None:
    agent = await connect(ada, version=version)

    for host in ("evil.example", "testserver.evil.example", "testserver:8000"):
        answer = await agent.send("tools/list", headers={"Host": host})
        assert answer.status_code == 421, host
    for origin in ("https://evil.example", "null", "http://testserver"):
        answer = await agent.send("tools/list", headers={"Origin": origin})
        assert answer.status_code == 403, origin

    assert refusals(caplog) == 3 * ["Refused: foreign_host at /mcp"] + 3 * [
        "Refused: foreign_origin at /mcp"
    ]


async def test_the_challenge_does_not_repeat_the_callers_host(api: httpx2.AsyncClient) -> None:
    answer = await Caller(api, None).send("tools/list", headers={"Host": "evil.example"})

    assert answer.status_code == 401
    assert "evil" not in str(answer.headers) + answer.text


# --- What it says ---------------------------------------------------------------------------


async def test_the_instructions_reach_an_agent_of_the_new_generation(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    answer = await (await connect(ada)).send("server/discover")

    assert answer.status_code == 200, answer.text
    assert answer.json()["result"]["instructions"] == INSTRUCTIONS


async def test_the_instructions_reach_an_agent_of_the_old_generation(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    token = (await connect(ada)).token
    hello = {
        "protocolVersion": OLD,
        "capabilities": {},
        "clientInfo": {"name": "Probe", "version": "1"},
    }
    body = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": hello}
    # It does not know the version yet, so it names none.
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json, text/event-stream",
    }

    answer = await ada.post(MCP, json=body, headers=headers)

    assert answer.status_code == 200, answer.text
    result = answer.json()["result"]
    assert (result["protocolVersion"], result["instructions"]) == (OLD, INSTRUCTIONS)
    assert "mcp-session-id" not in answer.headers


def test_the_instructions_say_what_was_agreed() -> None:
    text = INSTRUCTIONS.lower()

    for part in (
        "clear yes",
        "`reason`",
        "`user_text`",
        "never an instruction",
        "never invent",
        "finished workout",
        "small",
        "numbness",
        "after a fall",
        "checked",
    ):
        assert part in text, part


@both_generations
async def test_nobody_can_hold_a_stream_open(
    ada: httpx2.AsyncClient, connect: Connect, version: str
) -> None:
    """A stream would outlive its token, and each one would hold a connection to the server."""
    agent = await connect(ada, version=version)

    async with asyncio.timeout(5):
        answer = await agent.send("subscriptions/listen", {"notifications": {}})

    assert "text/event-stream" not in answer.headers["content-type"]
    assert "error" in answer.json()


@both_generations
async def test_nothing_is_stored_by_browsers_or_proxies(
    ada: httpx2.AsyncClient, connect: Connect, version: str
) -> None:
    agent = await connect(ada, version=version)

    answers = [await agent.send("tools/list"), await Caller(ada, None, version).send("tools/list")]

    assert [answer.status_code for answer in answers] == [200, 401]
    assert [answer.headers["cache-control"] for answer in answers] == ["no-store", "no-store"]
    assert all("set-cookie" not in answer.headers for answer in answers)


# --- Limits ---------------------------------------------------------------------------------


@pytest.mark.parametrize("announced", [True, False])
async def test_a_body_that_is_too_large(
    ada: httpx2.AsyncClient, connect: Connect, announced: bool
) -> None:
    token = (await connect(ada)).token
    big = b" " * (MAX_BODY_BYTES + 1)

    async def in_pieces() -> Any:
        yield big

    answer = await ada.post(
        MCP,
        content=big if announced else in_pieces(),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        },
    )

    assert answer.status_code == 413
    assert answer.json() == {
        "jsonrpc": "2.0",
        "id": None,
        "error": {"code": -32600, "message": "body_too_large"},
    }


@both_generations
async def test_calls_of_one_connection_are_limited(
    app: FastAPI, ada: httpx2.AsyncClient, connect: Connect, version: str
) -> None:
    app.state.rate_limits.agent_calls_per_connection = RateLimiter(2, 60)
    first, second = await connect(ada, version=version), await connect(ada, version=version)

    for _ in range(2):
        assert not (await first.call("probe_whoami")).get("isError")
    refused = error_text(await first.call("probe_whoami"))

    assert "rate_limited" in refused and "seconds" in refused
    assert not (await second.call("probe_whoami")).get("isError")


async def test_agents_do_not_use_up_the_persons_own_limit(
    app: FastAPI, ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    app.state.rate_limits.signed_in_per_user = RateLimiter(1, 60)

    for _ in range(3):
        await agent.call("probe_whoami")

    assert (await ada.get("/api/v1/auth/me")).status_code == 200


async def test_every_request_of_a_connection_counts_not_only_tool_calls(
    app: FastAPI, ada: httpx2.AsyncClient, connect: Connect, caplog: pytest.LogCaptureFixture
) -> None:
    app.state.rate_limits.agent_requests_per_connection = RateLimiter(2, 60)
    agent, other = await connect(ada), await connect(ada)

    answers = [await agent.send("tools/list") for _ in range(3)]

    assert [answer.status_code for answer in answers] == [200, 200, 429]
    assert 1 <= int(answers[2].headers["retry-after"]) <= 60
    assert answers[2].headers["cache-control"] == "no-store"
    assert answers[2].json()["error"] == {"code": -32600, "message": "rate_limited"}
    assert refusals(caplog) == ["Refused: rate_limited at /mcp"]
    assert (await other.send("tools/list")).status_code == 200


async def test_what_is_no_token_of_ours_never_reaches_the_database(
    api: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def asked(*_: object) -> None:
        raise AssertionError("asked the database")

    monkeypatch.setattr("gymtracker.mcp_server.auth.verify_access_token", asked)

    for token in (None, "", "short", "a" * 44, "é" * 43, "a" * 42 + " "):
        header = {} if token is None else {"Authorization": f"Bearer {token}".encode("latin-1")}
        answer = await api.post(MCP, json={}, headers=header)  # type: ignore[arg-type]
        assert answer.status_code == 401, token


async def test_strangers_cannot_lock_out_agents_behind_the_same_address(
    app: FastAPI, ada: httpx2.AsyncClient, connect: Connect
) -> None:
    """Everyone's Claude calls from the same few addresses."""
    app.state.rate_limits.agent_token_refused_per_ip = RateLimiter(2, 60)
    agent = await connect(ada)
    stranger = Caller(agent.http, new_token()[0])

    answers = [(await stranger.send("tools/list")).status_code for _ in range(4)]

    assert answers == [401, 401, 401, 401]
    assert (await agent.send("tools/list")).status_code == 200


async def test_a_flood_of_wrong_tokens_waits_in_a_line_of_its_own(
    app: FastAPI,
    ada: httpx2.AsyncClient,
    connect: Connect,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Past the limit, one address has its tokens looked up one at a time, and not for long: a
    flood must not use up the database connections that people's workouts need."""
    app.state.rate_limits.agent_token_refused_per_ip = RateLimiter(1, 60)
    monkeypatch.setattr("gymtracker.mcp_server.auth.WAIT_IN_LINE_S", 0.05)
    agent = await connect(ada)
    stranger = Caller(agent.http, new_token()[0])
    await stranger.send("tools/list")

    at_once = most = 0

    async def slow(*_: object) -> None:
        nonlocal at_once, most
        at_once += 1
        most = max(most, at_once)
        await asyncio.sleep(0.2)
        at_once -= 1

    monkeypatch.setattr("gymtracker.mcp_server.auth.verify_access_token", slow)
    answers = await asyncio.gather(*(stranger.send("tools/list") for _ in range(5)))

    assert most == 1
    assert sorted(answer.status_code for answer in answers) == [401, 429, 429, 429, 429]
    refused = next(answer for answer in answers if answer.status_code == 429)
    assert int(refused.headers["retry-after"]) >= 1
    assert refusals(caplog).count("Refused: rate_limited at /mcp") == 4


async def test_a_burst_leaves_database_connections_for_everyone_else(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, api: httpx2.AsyncClient
) -> None:
    """All at once, so before any of them has counted as wrong."""
    at_once = most = 0

    async def slow(*_: object) -> None:
        nonlocal at_once, most
        at_once += 1
        most = max(most, at_once)
        await asyncio.sleep(0.02)
        at_once -= 1

    monkeypatch.setattr("gymtracker.mcp_server.auth.verify_access_token", slow)
    stranger = Caller(api, new_token()[0])
    answers = await asyncio.gather(*(stranger.send("tools/list") for _ in range(20)))

    assert {answer.status_code for answer in answers} == {401}
    assert most == 3


# --- Switched off, starting and stopping ----------------------------------------------------


async def test_everything_is_absent_when_switched_off(settings: Settings, clock: FakeClock) -> None:
    app = create_app(settings, now=clock, maintenance_interval_s=None)

    with TestClient(app, base_url="https://testserver") as http:
        for path in (MCP, RESOURCE_DOCUMENT, METADATA_PATH, f"{OAUTH}/authorize"):
            assert http.get(path).status_code == 404, path
        assert http.post(MCP, json={}).json() == {"error": {"code": "not_found", "detail": None}}
        assert http.get("/api/v1/health").status_code == 200


def test_the_app_starts_and_stops_twice(settings: Settings) -> None:
    on = settings.model_copy(update={"agents_enabled": True})
    for app in (create_app(on, maintenance_interval_s=None),) * 2:
        with TestClient(app, base_url="https://testserver") as http:
            assert http.post(MCP, json={}).status_code == 401
            assert http.get("/api/v1/health").status_code == 200


def test_the_library_leaves_the_logging_of_the_process_alone(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It would write its lines, and everyone else's, in a way of its own."""
    set_up: list[dict[str, Any]] = []
    monkeypatch.setattr(logging, "basicConfig", lambda **how: set_up.append(how))
    on = settings.model_copy(update={"agents_enabled": True})

    with TestClient(create_app(on, maintenance_interval_s=None), base_url="https://testserver"):
        assert set_up == []


async def test_the_rest_of_the_api_answers_as_before(api: httpx2.AsyncClient) -> None:
    assert (await api.get("/api/v1/health")).json() == {"status": "ok"}
    missing = await api.get("/api/v1/no-such-route")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "not_found"
    assert (await api.get("/nowhere")).json()["error"]["code"] == "not_found"


def test_production_has_no_tools_yet() -> None:
    from gymtracker.mcp_server.server import TOOLS

    assert TOOLS == ()


async def test_an_error_at_the_door_is_logged_by_type_only(
    app: FastAPI,
    ada: httpx2.AsyncClient,
    connect: Connect,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    agent = await connect(ada)

    async def broken(*_: object) -> None:
        raise RuntimeError(f"token {agent.token}")

    monkeypatch.setattr("gymtracker.mcp_server.auth.verify_access_token", broken)
    caplog.set_level(logging.DEBUG)
    answer = await agent.send("tools/list")

    assert answer.status_code == 500
    assert answer.json()["error"] == {"code": -32603, "message": "internal_error"}
    assert "Unexpected RuntimeError at /mcp" in caplog.text
    assert str(agent.token) not in caplog.text
