"""An agent asks to be let in, and the person answers. All of it through the routes, so it holds
whether the library or our own code does a check."""

import asyncio
import logging
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select

from conftest import FakeClock, SignedInClient, refusals
from gymtracker.audit.models import AuditLog
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.main import create_app
from gymtracker.oauth.models import AgentConnection, OAuthCode, OAuthRequest
from gymtracker.ratelimit import RateLimiter
from oauth_support import (
    CALLBACK,
    CHALLENGE,
    DOCUMENT_URL,
    ISSUER,
    OAUTH,
    RESOURCE,
    STATE,
    Agent,
    FakeWeb,
    decide,
    document,
    json_answer,
    query_of,
    registered_agent,
)

ALL = ["history:read", "plans:write", "workouts:write"]


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb()


@pytest.fixture
def app(settings: Settings, clock: FakeClock, web: FakeWeb) -> FastAPI:
    return create_app(
        settings,
        now=clock,
        document_transport=web,
        resolve_document_host=web.resolve_host,
        maintenance_interval_s=None,
    )


@pytest.fixture
async def agent(api: httpx2.AsyncClient) -> Agent:
    return await registered_agent(api)


@pytest.fixture
def known_agent(api: httpx2.AsyncClient) -> Agent:
    """One that its own site vouches for."""
    return Agent(api, DOCUMENT_URL)


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


async def count(model: Any) -> int:
    async with system_db() as db:
        return await db.scalar(select(func.count()).select_from(model)) or 0


# --- the agent asks: /authorize ---


async def test_the_whole_flow(agent: Agent, ada: httpx2.AsyncClient) -> None:
    request_id = await agent.ask(scope="history:read plans:write offline_access")
    asked = await ada.get(f"{OAUTH}/requests/{request_id}")
    answer = await decide(ada, request_id, ["history:read", "plans:write"])

    assert asked.json() == {
        "client_name": "Example Agent",
        "client_host": None,
        "redirect_host": "agent.example",
        "local_only": False,
        "scopes": ["history:read", "plans:write"],
    }
    assert answer.status_code == 200
    redirect_to = answer.json()["redirect_to"]
    back = query_of(redirect_to)
    assert redirect_to.startswith(f"{CALLBACK}?")
    assert back == {"code": back["code"], "state": STATE, "iss": ISSUER}

    tokens = await agent.exchange(back["code"])

    assert tokens.status_code == 200
    assert tokens.headers["cache-control"] == "no-store"
    body = tokens.json()
    assert body == {
        "access_token": body["access_token"],
        "refresh_token": body["refresh_token"],
        "token_type": "Bearer",
        "expires_in": 3600,
        "scope": "history:read plans:write",
    }


async def test_what_is_kept_of_a_request(agent: Agent, clock: FakeClock) -> None:
    request_id = await agent.ask()

    async with system_db() as db:
        row = await db.get_one(OAuthRequest, UUID(request_id))
    assert (row.redirect_uri, row.state, row.scopes) == (CALLBACK, STATE, ALL)
    assert (row.code_challenge, row.resource) == (CHALLENGE, RESOURCE)
    assert (row.user_id, row.decided_at) == (None, None)
    assert row.expires_at == clock() + timedelta(minutes=30)


@pytest.mark.parametrize(
    ("changes", "error"),
    [
        ({"client_id": "someone-else"}, "unknown_agent"),
        ({"client_id": None}, "unknown_agent"),
        ({"client_id": "a\x00b"}, "unknown_agent"),
        ({"redirect_uri": "https://evil.example/callback"}, "redirect_not_allowed"),
        ({"redirect_uri": f"{CALLBACK}?more=1"}, "redirect_not_allowed"),
        ({"redirect_uri": f"{CALLBACK}/"}, "redirect_not_allowed"),
        ({"redirect_uri": "https://agent.example:444/callback"}, "redirect_not_allowed"),
        ({"redirect_uri": "not an address"}, "redirect_not_allowed"),
        # Wrong in a second way too: the library then looks for the client and address again.
        ({"redirect_uri": "https://evil.example/", "response_type": "x"}, "redirect_not_allowed"),
        ({"client_id": "someone-else", "code_challenge": None}, "unknown_agent"),
    ],
)
async def test_a_wrong_agent_or_address_is_never_redirected_to(
    agent: Agent, changes: dict[str, str | None], error: str
) -> None:
    answer = await agent.authorize(**changes)

    assert answer.status_code == 302
    assert answer.headers["location"] == f"/connect?error={error}"
    assert answer.headers["cache-control"] == "no-store"
    assert await count(OAuthRequest) == 0


MISTAKES = pytest.mark.parametrize(
    ("changes", "error"),
    [
        ({"code_challenge_method": "plain"}, "invalid_request"),
        ({"code_challenge": None}, "invalid_request"),
        ({"code_challenge": ""}, "invalid_request"),
        ({"code_challenge": "too-short"}, "invalid_request"),
        ({"code_challenge": CHALLENGE[:-1] + "\x00"}, "invalid_request"),
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"response_type": None}, "invalid_request"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
        ({"resource": f"{RESOURCE}/"}, "invalid_target"),
        ({"resource": ISSUER}, "invalid_target"),
        ({"resource": ""}, "invalid_target"),
        ({"resource": None}, "invalid_target"),
        ({"redirect_uri": None}, "invalid_request"),
    ],
)


@MISTAKES
async def test_other_mistakes_go_back_to_an_agent_its_site_vouches_for(
    known_agent: Agent, web: FakeWeb, changes: dict[str, str | None], error: str
) -> None:
    web.answer = lambda: json_answer(document(redirect_uris=[CALLBACK]))

    answer = await known_agent.authorize(**changes)

    assert answer.status_code == 302
    location = answer.headers["location"]
    assert location.startswith(f"{CALLBACK}?")
    back = query_of(location)
    assert (back["error"], back["state"], back["iss"]) == (error, STATE, ISSUER)
    assert "code" not in back
    assert await count(OAuthRequest) == 0


@MISTAKES
async def test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us(
    agent: Agent, changes: dict[str, str | None], error: str
) -> None:
    """Anyone can register an agent. Its mistakes would make our address a link to any site."""
    answer = await agent.authorize(**changes)

    assert answer.status_code == 302
    assert answer.headers["location"] == "/connect?error=request_invalid"
    assert answer.headers["cache-control"] == "no-store"
    assert await count(OAuthRequest) == 0


@pytest.mark.parametrize("state", ["", "a b&iss=https://evil.example&code=x#y", None])
async def test_the_agents_state_comes_back_as_it_was(
    known_agent: Agent, ada: httpx2.AsyncClient, state: str | None
) -> None:
    refused = await known_agent.authorize(state=state, resource=None)
    request_id = await known_agent.ask(state=state)
    await ada.get(f"{OAUTH}/requests/{request_id}")
    allowed = await decide(ada, request_id, ALL)

    for location in (refused.headers["location"], allowed.json()["redirect_to"]):
        back = query_of(location)
        assert back.get("state") == state
        assert back["iss"] == ISSUER


@pytest.mark.parametrize("state", ["\x00", "é", "x" * 2001])
async def test_a_state_we_could_not_keep_is_refused(known_agent: Agent, state: str) -> None:
    answer = await known_agent.authorize(state=state)

    assert query_of(answer.headers["location"])["error"] == "invalid_request"
    assert await count(OAuthRequest) == 0


async def test_an_address_with_a_query_keeps_it(
    known_agent: Agent, ada: httpx2.AsyncClient, web: FakeWeb
) -> None:
    callback = "https://agent.example/cb?tenant=a+b"
    web.answer = lambda: json_answer(document(redirect_uris=[callback]))

    refused = await known_agent.authorize(redirect_uri=callback, resource=None)
    allowed = await decide(ada, await known_agent.ask(redirect_uri=callback), ALL)

    for location in (refused.headers["location"], allowed.json()["redirect_to"]):
        assert location.startswith(f"{callback}&")


async def test_a_program_on_this_computer_may_use_any_port(
    api: httpx2.AsyncClient, ada: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api, "http://localhost/callback")
    here = "http://localhost:3118/callback"

    request_id = await agent.ask(redirect_uri=here)
    asked = (await ada.get(f"{OAUTH}/requests/{request_id}")).json()
    redirect_to = (await decide(ada, request_id, ALL)).json()["redirect_to"]

    assert (asked["redirect_host"], asked["local_only"]) == ("localhost", True)
    assert redirect_to.startswith(f"{here}?")
    code = query_of(redirect_to)["code"]
    other_port = await agent.exchange(code, redirect_uri="http://localhost:3119/callback")
    assert other_port.status_code == 400
    assert (await agent.exchange(code, redirect_uri=here)).status_code == 200


async def test_an_agent_known_by_its_document_shows_its_host(
    api: httpx2.AsyncClient, ada: httpx2.AsyncClient, web: FakeWeb
) -> None:
    web.answer = lambda: json_answer(document(client_name=None))
    request_id = await Agent(api, DOCUMENT_URL).ask()

    asked = (await ada.get(f"{OAUTH}/requests/{request_id}")).json()

    assert (asked["client_name"], asked["client_host"]) == (None, "agent.example")


async def test_authorizing_needs_a_document_that_can_be_had(
    api: httpx2.AsyncClient, web: FakeWeb, clock: FakeClock, ada: httpx2.AsyncClient
) -> None:
    """Also for an agent already connected: the stored document is for `/token` and `/revoke`."""
    agent = Agent(api, DOCUMENT_URL)
    await agent.connect(ada)
    clock.advance(minutes=61)
    web.answer = lambda: json_answer(status=503)

    answer = await agent.authorize()

    assert answer.headers["location"] == "/connect?error=unknown_agent"


async def test_asking_is_limited(app: FastAPI, agent: Agent, known_agent: Agent) -> None:
    """Each request is a row on the disk everyone's workouts are on, and needs no account."""
    limits = app.state.rate_limits
    limits.agent_request_per_ip = RateLimiter(1, 60)
    await agent.ask()

    async def both_are_refused() -> None:
        ours, back = await agent.authorize(), await known_agent.authorize()
        assert ours.headers["location"] == "/connect?error=try_later"
        assert query_of(back.headers["location"])["error"] == "temporarily_unavailable"

    await both_are_refused()
    limits.agent_request_per_ip = RateLimiter(5, 60)
    limits.agent_request_total = RateLimiter(0, 60)
    await both_are_refused()
    assert await count(OAuthRequest) == 1


async def test_a_failure_of_ours_is_answered_without_details(
    agent: Agent,
    known_agent: Agent,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def fails(*_: Any, **__: Any) -> None:
        raise RuntimeError("row of ada@example.org")

    monkeypatch.setattr("gymtracker.oauth.provider.add_request", fails)

    assert (await agent.authorize()).headers["location"] == "/connect?error=try_later"
    answer = await known_agent.authorize()

    back = query_of(answer.headers["location"])
    assert (back["error"], back["iss"]) == ("server_error", ISSUER)
    assert "ada@" not in caplog.text + answer.headers["location"]


# --- the person answers: /requests ---


async def test_the_first_person_to_open_a_request_owns_it(
    agent: Agent, ada: httpx2.AsyncClient, signed_in_client: SignedInClient
) -> None:
    ben = await signed_in_client("ben@example.org")
    request_id = await agent.ask()
    assert (await ada.get(f"{OAUTH}/requests/{request_id}")).status_code == 200

    seen = await ben.get(f"{OAUTH}/requests/{request_id}")
    decided = await decide(ben, request_id, ALL)

    for answer in (seen, decided):
        assert answer.status_code == 404
        assert answer.json()["error"]["code"] == "request_not_found"
    assert (await ada.get(f"{OAUTH}/requests/{request_id}")).status_code == 200
    assert await count(AgentConnection) == 0


async def test_two_people_opening_at_once(
    agent: Agent, ada: httpx2.AsyncClient, signed_in_client: SignedInClient
) -> None:
    ben = await signed_in_client("ben@example.org")
    request_id = await agent.ask()

    async with system_db() as db:  # both wait for the row, then go on one after the other
        await db.execute(select(OAuthRequest).with_for_update())
        both = [
            asyncio.create_task(who.get(f"{OAUTH}/requests/{request_id}")) for who in (ada, ben)
        ]
        await asyncio.sleep(0.3)
    answers = await asyncio.gather(*both)

    assert sorted(answer.status_code for answer in answers) == [200, 404]


async def test_a_request_nobody_opened_can_be_answered(
    agent: Agent, ada: httpx2.AsyncClient
) -> None:
    assert (await decide(ada, await agent.ask(), ALL)).status_code == 200


@pytest.mark.parametrize("allow", [True, False])
async def test_a_request_is_answered_once(
    agent: Agent, ada: httpx2.AsyncClient, allow: bool
) -> None:
    request_id = await agent.ask()
    assert (await decide(ada, request_id, ALL, allow=allow)).status_code == 200

    again = await decide(ada, request_id, ALL)
    seen = await ada.get(f"{OAUTH}/requests/{request_id}")

    for answer in (again, seen):
        assert answer.status_code == 409
        assert answer.json()["error"]["code"] == "request_decided"
    assert await count(OAuthCode) == int(allow)


async def test_two_answers_at_once(agent: Agent, ada: httpx2.AsyncClient) -> None:
    request_id = await agent.ask()

    async with system_db() as db:
        await db.execute(select(OAuthRequest).with_for_update())
        both = [asyncio.create_task(decide(ada, request_id, ALL)) for _ in range(2)]
        await asyncio.sleep(0.3)
    answers = await asyncio.gather(*both)

    assert sorted(answer.status_code for answer in answers) == [200, 409]
    assert await count(OAuthCode) == 1


async def test_an_expired_request_is_gone(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock
) -> None:
    request_id = await agent.ask()
    clock.advance(minutes=29, seconds=59)
    assert (await ada.get(f"{OAUTH}/requests/{request_id}")).status_code == 200
    clock.advance(seconds=1)

    assert (await ada.get(f"{OAUTH}/requests/{request_id}")).status_code == 404
    assert (await decide(ada, request_id, ALL)).status_code == 404
    assert (await ada.get(f"{OAUTH}/requests/{uuid4()}")).status_code == 404


async def test_denying_tells_the_agent(agent: Agent, ada: httpx2.AsyncClient) -> None:
    answer = await decide(ada, await agent.ask(), [], allow=False)

    assert query_of(answer.json()["redirect_to"]) == {
        "error": "access_denied",
        "state": STATE,
        "iss": ISSUER,
    }
    assert await count(AgentConnection) == await count(OAuthCode) == 0


async def test_permissions_can_only_shrink(agent: Agent, ada: httpx2.AsyncClient) -> None:
    request_id = await agent.ask(scope="history:read plans:write")

    for scopes in (["history:read", "workouts:write"], ["rehab:read"], []):
        refused = await decide(ada, request_id, scopes)
        assert refused.status_code == 400
        assert refused.json()["error"]["code"] == "invalid_scopes"
    unknown = await decide(ada, request_id, ["everything"])
    assert unknown.status_code == 422

    twice = ["history:read", "history:read"]
    code = query_of((await decide(ada, request_id, twice)).json()["redirect_to"])["code"]
    assert (await agent.exchange(code)).json()["scope"] == "history:read"


@pytest.mark.parametrize(
    "scopes", [["plans:write"], ["workouts:write"], ["plans:write", "workouts:write"]]
)
async def test_changing_and_logging_need_reading(
    agent: Agent, ada: httpx2.AsyncClient, scopes: list[str]
) -> None:
    request_id = await agent.ask()

    refused = await decide(ada, request_id, scopes)

    assert refused.status_code == 400
    assert refused.json()["error"]["code"] == "invalid_scopes"
    assert await count(AgentConnection) == await count(OAuthCode) == 0
    # It is not used up: the person can still answer.
    assert (await decide(ada, request_id, ["history:read", *scopes])).status_code == 200


@pytest.mark.parametrize("scope", ["plans:write", "workouts:write"])
async def test_an_agent_that_forgets_reading_is_taken_to_ask_for_it(
    agent: Agent, ada: httpx2.AsyncClient, scope: str
) -> None:
    """Otherwise nobody could let it in. The person sees the switch, and the token says so."""
    request_id = await agent.ask(scope=scope)

    asked = (await ada.get(f"{OAUTH}/requests/{request_id}")).json()["scopes"]
    code = query_of((await decide(ada, request_id, asked)).json()["redirect_to"])["code"]

    assert asked == ["history:read", scope]
    assert (await agent.exchange(code)).json()["scope"] == f"history:read {scope}"


async def test_connecting_again_replaces_the_permissions(
    agent: Agent, ada: httpx2.AsyncClient
) -> None:
    """One connection for a person and an agent: two devices share it."""
    first = await agent.connect(ada, ["history:read"])
    await agent.connect(ada, ["history:read", "plans:write"])

    refreshed = await agent.refresh(first["refresh_token"])

    assert refreshed.json()["scope"] == "history:read plans:write"
    assert await count(AgentConnection) == 1


async def test_a_demo_cannot_connect_an_agent(
    app: FastAPI, agent: Agent, ada: httpx2.AsyncClient
) -> None:
    """Nor open the request: it would then belong to the demo, and not to the visitor's account."""
    transport = httpx2.ASGITransport(app=app)
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as demo:
        me = await demo.post("/api/v1/demo", json={})
        assert me.status_code in (200, 201), me.text
        demo.headers["X-CSRF-Token"] = (await demo.get("/api/v1/auth/me")).json()["csrf_token"]
        request_id = await agent.ask()

        seen = await demo.get(f"{OAUTH}/requests/{request_id}")
        decided = await decide(demo, request_id, ALL)

    for answer in (seen, decided):
        assert answer.status_code == 403
        assert answer.json()["error"]["code"] == "not_in_demo"
    assert (await ada.get(f"{OAUTH}/requests/{request_id}")).status_code == 200


async def test_answering_needs_the_csrf_token(
    agent: Agent, ada: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Or any web page could let an agent in on its visitor's behalf."""
    request_id = await agent.ask()
    del ada.headers["X-CSRF-Token"]

    answer = await decide(ada, request_id, ALL)

    assert answer.status_code == 403
    assert refusals(caplog) == [
        "Refused: csrf_failed at /api/v1/oauth/requests/{request_id}/decision"
    ]
    assert await count(AgentConnection) == 0


async def test_connecting_is_in_the_security_log(agent: Agent, ada: httpx2.AsyncClient) -> None:
    code = await agent.approved(ada)

    async with system_db() as db:
        entry = await db.scalar(select(AuditLog).where(AuditLog.action == "agent_connected"))
        connection = (await db.scalars(select(AgentConnection))).one()
    assert entry is not None
    assert (entry.actor_user_id, entry.target) == (connection.user_id, str(connection.id))
    assert entry.meta is None
    assert code not in str(vars(entry))


async def test_the_export_names_the_connections(
    agent: Agent, ada: httpx2.AsyncClient, signed_in_client: SignedInClient
) -> None:
    tokens = await agent.connect(ada, ["history:read"])
    ben = await signed_in_client("ben@example.org")

    export = await ada.post("/api/v1/me/export")

    connections = export.json()["agent_connections"]
    async with system_db() as db:
        connection_id = str((await db.scalars(select(AgentConnection.id))).one())
    assert connections == [
        {
            "id": connection_id,  # the lines of `agent_activity` name it
            "client_id": agent.client_id,
            "client_name": "Example Agent",
            "scopes": ["history:read"],
            "created_at": "2026-12-10T12:00:00+00:00",
            "last_used_at": None,
            "revoked_at": None,
        }
    ]
    assert tokens["access_token"] not in export.text
    assert tokens["refresh_token"] not in export.text
    assert (await ben.post("/api/v1/me/export")).json()["agent_connections"] == []


async def test_nothing_secret_is_logged(
    agent: Agent, ada: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    code = await agent.approved(ada)
    first = (await agent.exchange(code)).json()
    second = (await agent.refresh(first["refresh_token"])).json()
    await agent.exchange(code)
    await agent.refresh(first["refresh_token"])
    await agent.revoke(second["refresh_token"])
    await agent.authorize(resource="https://other.example/mcp")
    await agent.authorize(client_id="someone-else")

    secrets = [code, *(t[k] for t in (first, second) for k in ("access_token", "refresh_token"))]
    for private in [*secrets, STATE, agent.client_id, "someone-else", "agent.example", "ada@"]:
        assert private not in caplog.text
