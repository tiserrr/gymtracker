"""Codes and tokens: exchanged once, refreshed once, revoked at once."""

import asyncio
import base64
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from mcp.server.auth.provider import TokenError
from sqlalchemy import func, select, update

from conftest import FakeClock, SignedInClient
from gymtracker.audit.models import AuditLog
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.main import create_app
from gymtracker.oauth.grants import AccessGrant, refresh, verify_access_token
from gymtracker.oauth.models import (
    AgentConnection,
    OAuthClient,
    OAuthCode,
    OAuthRequest,
    StoredToken,
)
from gymtracker.ratelimit import RateLimiter, RateLimits
from gymtracker.users.models import User
from oauth_support import (
    DOCUMENT_URL,
    OAUTH,
    RESOURCE,
    VERIFIER,
    Agent,
    FakeWeb,
    document,
    json_answer,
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
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


Check = Callable[[str], Awaitable[AccessGrant | None]]


@pytest.fixture
def check(clock: FakeClock) -> Check:
    """What the MCP server will do with the token of every call."""

    async def _check(token: str) -> AccessGrant | None:
        async with system_db() as db:
            return await verify_access_token(db, token, clock())

    return _check


async def audited(action: str) -> int:
    async with system_db() as db:
        found = select(func.count()).select_from(AuditLog).where(AuditLog.action == action)
        return await db.scalar(found) or 0


def refused(answer: httpx2.Response, error: str = "invalid_grant", status: int = 400) -> bool:
    assert (answer.status_code, answer.json()["error"]) == (status, error), answer.text
    assert answer.headers["cache-control"] == "no-store"
    return True


async def hold_the_connection(*calls: Callable[[], Awaitable[httpx2.Response]]) -> list[Any]:
    """Starts the calls while the connection is locked, so all of them are under way before the
    first can finish."""
    async with system_db() as db:
        await db.execute(select(AgentConnection).with_for_update())
        tasks = []
        for call in calls:
            tasks.append(asyncio.ensure_future(call()))
            await asyncio.sleep(0.2)
    return await asyncio.gather(*tasks)


# --- a code ---


@pytest.mark.parametrize(
    ("changes", "error"),
    [
        ({"code_verifier": "x" * 43}, "invalid_grant"),
        ({"code_verifier": None}, "invalid_request"),
        ({"redirect_uri": "https://agent.example/other"}, "invalid_request"),
        ({"redirect_uri": None}, "invalid_request"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
        ({"resource": f"{RESOURCE}/"}, "invalid_target"),
        ({"resource": None}, "invalid_target"),
        ({"code": "never-given"}, "invalid_grant"),
        ({"grant_type": "password"}, "unsupported_grant_type"),
        ({"grant_type": None}, "invalid_request"),
    ],
)
async def test_a_wrong_exchange_gives_nothing_and_spends_nothing(
    agent: Agent, ada: httpx2.AsyncClient, changes: dict[str, str | None], error: str
) -> None:
    code = await agent.approved(ada)

    sent = {"code": code} | changes  # `code` itself is one of the things that can be wrong
    answer = await agent.exchange(**sent)  # type: ignore[arg-type]

    assert refused(answer, error)
    assert (await agent.exchange(code)).status_code == 200


async def test_a_code_used_twice_takes_back_what_it_gave(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    code = await agent.approved(ada)
    tokens = (await agent.exchange(code)).json()
    tokens = (await agent.refresh(tokens["refresh_token"])).json()
    assert await check(tokens["access_token"])

    assert refused(await agent.exchange(code))

    assert await check(tokens["access_token"]) is None
    assert refused(await agent.refresh(tokens["refresh_token"]))
    assert await audited("agent_token_reuse") == 1


async def test_a_used_code_without_its_verifier_takes_nothing_back(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    """Whoever saw a code in passing could otherwise disconnect the agent."""
    code = await agent.approved(ada)
    tokens = (await agent.exchange(code)).json()

    assert refused(await agent.exchange(code, code_verifier="x" * 43))

    assert await check(tokens["access_token"])


async def test_a_code_exchanged_twice_at_once(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    code = await agent.approved(ada)

    answers = await hold_the_connection(*[lambda: agent.exchange(code)] * 2)

    assert sorted(answer.status_code for answer in answers) == [200, 400]
    [won] = [answer.json() for answer in answers if answer.status_code == 200]
    assert await check(won["access_token"]) is None  # used twice, so taken back


async def test_a_code_lasts_a_minute(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock
) -> None:
    in_time, late = await agent.approved(ada), await agent.approved(ada)
    clock.advance(seconds=59)
    assert (await agent.exchange(in_time)).status_code == 200
    clock.advance(seconds=1)

    assert refused(await agent.exchange(late))


async def test_another_agents_code(
    api: httpx2.AsyncClient, agent: Agent, ada: httpx2.AsyncClient
) -> None:
    code = await agent.approved(ada)
    other = await registered_agent(api)

    assert refused(await other.exchange(code))
    assert (await agent.exchange(code)).status_code == 200


async def test_a_code_of_a_connection_ended_meanwhile(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock
) -> None:
    code = await agent.approved(ada)
    await disconnect(clock)

    assert refused(await agent.exchange(code))


async def disconnect(clock: FakeClock) -> None:
    """As the Agents page will (stage 2, Task 9)."""
    async with system_db() as db:
        await db.execute(update(AgentConnection).values(revoked_at=clock()))


async def test_only_hashes_are_stored(agent: Agent, ada: httpx2.AsyncClient) -> None:
    code = await agent.approved(ada)
    tokens = (await agent.exchange(code)).json()
    async with system_db() as db:
        rows = [
            str({c.name: getattr(row, c.name) for c in model.__table__.columns})
            for model in (OAuthRequest, OAuthCode, StoredToken, AgentConnection)
            for row in await db.scalars(select(model))
        ]

    assert len(rows) == 5
    for secret in (code, tokens["access_token"], tokens["refresh_token"], VERIFIER):
        assert len(secret) >= 43
        assert not [row for row in rows if secret in row]


# --- refreshing ---


async def test_refreshing_changes_both_tokens(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    first = await agent.connect(ada)

    answer = await agent.refresh(first["refresh_token"])

    assert answer.status_code == 200
    second = answer.json()
    assert (second["token_type"], second["expires_in"]) == ("Bearer", 3600)
    assert second["scope"] == " ".join(ALL)
    assert not {second["access_token"], second["refresh_token"]} & set(first.values())
    assert await check(second["access_token"])


async def test_a_spent_refresh_token_revokes_the_family(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    other_device = await agent.connect(ada)
    first = await agent.connect(ada)
    second = (await agent.refresh(first["refresh_token"])).json()

    assert refused(await agent.refresh(first["refresh_token"]))

    assert await check(first["access_token"]) is None
    assert await check(second["access_token"]) is None
    assert refused(await agent.refresh(second["refresh_token"]))
    assert await check(other_device["access_token"])  # a sign-in of its own
    assert await audited("agent_token_reuse") == 1  # once, however often it is tried


async def test_two_refreshes_at_once(agent: Agent, ada: httpx2.AsyncClient) -> None:
    token = (await agent.connect(ada))["refresh_token"]

    answers = await hold_the_connection(*[lambda: agent.refresh(token)] * 2)

    assert sorted(answer.status_code for answer in answers) == [200, 400]
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(StoredToken)) == 2 + 2


async def test_a_token_made_while_the_family_is_revoked_does_not_survive(
    agent: Agent, ada: httpx2.AsyncClient
) -> None:
    """A thief's replay and the agent's next refresh at the same moment, in either order."""
    for replay_first in (False, True):
        first = await agent.connect(ada)
        second = (await agent.refresh(first["refresh_token"])).json()
        calls = [
            lambda token=second["refresh_token"]: agent.refresh(token),
            lambda token=first["refresh_token"]: agent.refresh(token),
        ]

        await hold_the_connection(*(reversed(calls) if replay_first else calls))

        async with system_db() as db:
            live = select(StoredToken).where(StoredToken.revoked_at.is_(None))
            assert list(await db.scalars(live)) == []


async def test_how_long_tokens_last(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock, check: Check
) -> None:
    first = await agent.connect(ada)
    clock.advance(minutes=59, seconds=59)
    assert await check(first["access_token"])
    clock.advance(seconds=1)
    assert await check(first["access_token"]) is None
    clock.advance(days=29, hours=22)
    second = await agent.refresh(first["refresh_token"])
    assert second.status_code == 200
    clock.advance(days=30)

    assert refused(await agent.refresh(second.json()["refresh_token"]))
    assert await audited("agent_token_reuse") == 0


async def test_each_kind_of_token_is_only_that(
    agent: Agent, ada: httpx2.AsyncClient, check: Check, clock: FakeClock
) -> None:
    tokens = await agent.connect(ada)

    assert await check(tokens["refresh_token"]) is None
    assert refused(await agent.refresh(tokens["access_token"]))
    assert await check(tokens["access_token"])
    async with system_db() as db:  # the route has looked at the kind before it gets here
        assert isinstance(
            await refresh(db, tokens["access_token"], RESOURCE, clock(), RateLimits()), TokenError
        )


@pytest.mark.parametrize("resource", ["https://other.example/mcp", None])
async def test_a_refresh_for_another_server(
    agent: Agent, ada: httpx2.AsyncClient, resource: str | None
) -> None:
    token = (await agent.connect(ada))["refresh_token"]

    assert refused(await agent.refresh(token, resource=resource), "invalid_target")
    assert (await agent.refresh(token)).status_code == 200


async def test_what_was_granted_for_an_old_address_ends_when_the_server_moves(
    app: FastAPI, agent: Agent, ada: httpx2.AsyncClient
) -> None:
    token = (await agent.connect(ada))["refresh_token"]
    code = await agent.approved(ada)
    app.state.settings = app.state.settings.model_copy(update={"public_url": "https://new.example"})
    new = "https://new.example/mcp"

    assert refused(await agent.refresh(token, resource=new), "invalid_target")
    assert refused(await agent.exchange(code, resource=new), "invalid_target")


async def test_another_agents_refresh_token(
    api: httpx2.AsyncClient, agent: Agent, ada: httpx2.AsyncClient
) -> None:
    first = await agent.connect(ada)
    second = (await agent.refresh(first["refresh_token"])).json()
    other = await registered_agent(api)

    for token in (first["refresh_token"], second["refresh_token"]):
        assert refused(await other.refresh(token))
    assert (await agent.refresh(second["refresh_token"])).status_code == 200


async def test_a_refresh_cannot_ask_for_more(agent: Agent, ada: httpx2.AsyncClient) -> None:
    token = (await agent.connect(ada, ["history:read"]))["refresh_token"]

    assert refused(await agent.refresh(token, scope="history:read plans:write"), "invalid_scope")
    assert (await agent.refresh(token)).json()["scope"] == "history:read"


async def test_refreshing_is_limited_for_a_person(
    app: FastAPI, api: httpx2.AsyncClient, agent: Agent, ada: httpx2.AsyncClient
) -> None:
    """Each refresh is two rows, kept for up to 30 days to notice a copy."""
    app.state.rate_limits.agent_refresh_per_user = RateLimiter(2, 60)
    other = await registered_agent(api)
    first, second = await agent.connect(ada), await other.connect(ada)
    first = (await agent.refresh(first["refresh_token"])).json()
    second = (await other.refresh(second["refresh_token"])).json()

    answer = await agent.refresh(first["refresh_token"])

    assert refused(answer, "temporarily_unavailable", 429)
    assert int(answer.headers["retry-after"]) > 0
    app.state.rate_limits.agent_refresh_per_user = RateLimiter(2, 60)
    assert (await agent.refresh(first["refresh_token"])).status_code == 200  # it was not spent


# --- checking a token, on every call ---


async def test_what_a_token_says(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock, check: Check
) -> None:
    grant = await check((await agent.connect(ada, ["history:read"]))["access_token"])

    async with system_db() as db:
        connection = (await db.scalars(select(AgentConnection))).one()
        ada_id = (await db.scalars(select(User.id).where(User.email == "ada@example.org"))).one()
    assert grant == AccessGrant(
        user_id=ada_id,
        connection_id=connection.id,
        client_name="Example Agent",
        scopes=frozenset({"history:read"}),
        resource=RESOURCE,
        expires_at=clock() + timedelta(hours=1),
    )


async def test_a_token_we_never_made(check: Check) -> None:
    for token in ("", "x" * 43, "é\x00"):
        assert await check(token) is None


async def test_a_connection_ended_by_the_person_ends_at_once(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock, check: Check
) -> None:
    tokens = await agent.connect(ada)
    await disconnect(clock)

    assert await check(tokens["access_token"]) is None
    assert refused(await agent.refresh(tokens["refresh_token"]))

    again = await agent.connect(ada)  # a new connection does not wake the old one's tokens
    assert await check(again["access_token"])
    assert await check(tokens["access_token"]) is None
    assert refused(await agent.refresh(tokens["refresh_token"]))


async def test_narrowing_a_connection_counts_for_the_next_call(
    agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    token = (await agent.connect(ada))["access_token"]
    async with system_db() as db:
        await db.execute(update(AgentConnection).values(scopes=["history:read"]))

    grant = await check(token)

    assert grant is not None
    assert grant.scopes == {"history:read"}


async def test_last_used_moves_at_most_once_a_minute(
    agent: Agent, ada: httpx2.AsyncClient, clock: FakeClock, check: Check
) -> None:
    token = (await agent.connect(ada))["access_token"]
    start = clock()

    async def used() -> Any:
        await check(token)
        async with system_db() as db:
            return await db.scalar(select(AgentConnection.last_used_at))

    assert await used() == start
    clock.advance(seconds=59)
    assert await used() == start
    clock.advance(seconds=1)
    assert await used() == start + timedelta(minutes=1)


# --- revoking ---


@pytest.mark.parametrize("which", ["access_token", "refresh_token"])
@pytest.mark.parametrize("hint", [None, "access_token", "refresh_token"])
async def test_revoking_either_token_revokes_the_family(
    agent: Agent, ada: httpx2.AsyncClient, check: Check, which: str, hint: str | None
) -> None:
    other_device = await agent.connect(ada)
    first = await agent.connect(ada)
    second = (await agent.refresh(first["refresh_token"])).json()

    answer = await agent.revoke(second[which], token_type_hint=hint)

    assert (answer.status_code, answer.content) == (200, b"")
    assert await check(first["access_token"]) is None
    assert await check(second["access_token"]) is None
    assert refused(await agent.refresh(second["refresh_token"]))
    assert await check(other_device["access_token"])
    assert (await agent.revoke(second[which])).status_code == 200  # and again changes nothing
    assert await audited("agent_revoked") == 1
    assert await audited("agent_token_reuse") == 0


async def test_another_agent_cannot_revoke(
    api: httpx2.AsyncClient, agent: Agent, ada: httpx2.AsyncClient, check: Check
) -> None:
    tokens = await agent.connect(ada)
    other = await registered_agent(api)

    for token in (tokens["access_token"], tokens["refresh_token"], "never-given"):
        assert (await other.revoke(token)).status_code == 200  # it says nothing about the token
    assert await check(tokens["access_token"])


async def test_who_revokes_is_in_the_security_log(agent: Agent, ada: httpx2.AsyncClient) -> None:
    tokens = await agent.connect(ada)
    await agent.revoke(tokens["access_token"])

    async with system_db() as db:
        entry = await db.scalar(select(AuditLog).where(AuditLog.action == "agent_revoked"))
        connection = (await db.scalars(select(AgentConnection))).one()
    assert entry is not None
    assert (entry.actor_user_id, entry.target, entry.meta) == (
        connection.user_id,
        str(connection.id),
        None,
    )


# --- who calls these two addresses ---


async def test_an_unknown_agent(agent: Agent) -> None:
    assert refused(await agent.exchange("x", client_id="nobody"), "invalid_client", 401)
    assert refused(await agent.exchange("x", client_id=None), "invalid_client", 401)
    assert (await agent.revoke("x", client_id="nobody")).status_code == 401


async def test_the_id_may_come_in_the_header(agent: Agent, ada: httpx2.AsyncClient) -> None:
    code = await agent.approved(ada)
    basic = base64.b64encode(f"{agent.client_id}:".encode()).decode()
    agent.http.headers["Authorization"] = f"Basic {basic}"

    assert (await agent.exchange(code, client_id=None)).status_code == 200


async def test_a_body_that_is_no_form(api: httpx2.AsyncClient, agent: Agent) -> None:
    for content, kind in [
        (b'{"grant_type": "refresh_token"}', "application/json"),
        (b"\xff\x00", "application/x-www-form-urlencoded"),
        (b"nonsense", "multipart/form-data; boundary=x"),
        (b"nonsense", "multipart/form-data"),
    ]:
        for path in ("token", "revoke"):
            answer = await api.post(
                f"{OAUTH}/{path}", content=content, headers={"Content-Type": kind}
            )
            assert answer.status_code in (400, 401), answer.text
            assert isinstance(answer.json()["error"], str)


@pytest.mark.parametrize("path", ["token", "revoke"])
async def test_only_the_usual_kind_of_form_is_read(
    api: httpx2.AsyncClient, agent: Agent, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """The parts of a multipart body name their own encoding. Python has some that take many
    seconds for a small body, and would keep everyone else waiting."""

    async def reads(_: Any) -> None:
        raise AssertionError("the body was read")

    monkeypatch.setattr("starlette.requests.Request.form", reads)
    part = f'--b\r\nContent-Disposition: form-data; name="client_id"\r\n\r\n{agent.client_id}'
    for kind in ("multipart/form-data; boundary=b; charset=punycode", "text/plain", ""):
        answer = await api.post(
            f"{OAUTH}/{path}", content=f"{part}\r\n--b--\r\n", headers={"Content-Type": kind}
        )
        assert refused(answer, "invalid_request")


async def test_a_signed_in_browser_is_no_help_here(agent: Agent, ada: httpx2.AsyncClient) -> None:
    """These addresses skip the CSRF check, which is safe because they ignore the session."""
    code = await agent.approved(ada)
    del ada.headers["X-CSRF-Token"]

    assert refused(await Agent(ada, agent.client_id).exchange("guess"))
    assert (await Agent(ada, agent.client_id).exchange(code)).status_code == 200


@pytest.mark.parametrize("path", ["token", "revoke"])
async def test_each_agent_has_a_limit(
    app: FastAPI, api: httpx2.AsyncClient, agent: Agent, path: str
) -> None:
    app.state.rate_limits.agent_token_per_client = RateLimiter(2, 60)

    async def call(client_id: str, address: str = "203.0.113.9") -> httpx2.Response:
        body = {"client_id": client_id, "resource": RESOURCE}
        transport = httpx2.ASGITransport(app=app, client=(address, 1))
        async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
            return await http.post(f"{OAUTH}/{path}", data=body)

    answers = [await call(agent.client_id) for _ in range(3)]

    assert [answer.status_code for answer in answers] == [400, 400, 429]
    assert answers[2].json() == {"error": "temporarily_unavailable"}
    assert int(answers[2].headers["retry-after"]) > 0
    assert (await call("another")).status_code == 401
    # An agent's id is no secret: a stranger must not be able to use up its limit.
    assert (await call(agent.client_id, "198.51.100.7")).status_code == 400


# --- an agent whose document has run out ---


@pytest.fixture
async def documented(
    api: httpx2.AsyncClient, ada: httpx2.AsyncClient, clock: FakeClock
) -> tuple[Agent, dict[str, Any]]:
    """An agent known by its document, connected, and the document has run out."""
    agent = Agent(api, DOCUMENT_URL)
    tokens = await agent.connect(ada)
    clock.advance(minutes=61)
    return agent, tokens


def _unreachable() -> httpx2.Response:
    raise httpx2.ConnectError("refused")


@pytest.mark.parametrize(
    "down",
    [
        _unreachable,
        lambda: json_answer(status=500),
        lambda: json_answer(status=503),
        lambda: json_answer(status=429),
    ],
    ids=["unreachable", "500", "503", "429"],
)
async def test_an_outage_does_not_end_a_connection(
    documented: tuple[Agent, dict[str, Any]], web: FakeWeb, down: Callable[[], httpx2.Response]
) -> None:
    agent, tokens = documented
    web.answer = down

    for _ in range(5):  # more often than we may ask for the document
        answer = await agent.refresh(tokens["refresh_token"])
        assert answer.status_code == 200, answer.text
        tokens = answer.json()

    assert len(web.requests) == 3  # the first is from when it was connected
    assert (await agent.revoke(tokens["refresh_token"])).status_code == 200


GONE = [
    lambda: json_answer(status=404),
    lambda: json_answer(status=410),
    lambda: json_answer(status=302, headers={"Location": "https://agent.example/new"}),
    lambda: json_answer(document(client_id="https://other.example/client.json")),
    lambda: json_answer(document(redirect_uris=["http://evil.example/"])),
    lambda: json_answer([]),
    lambda: json_answer(headers={"Content-Type": "text/html"}),
]


@pytest.mark.parametrize(
    "answer", GONE, ids=["404", "410", "moved", "other-id", "redirects", "no-document", "html"]
)
async def test_an_agent_its_own_site_no_longer_vouches_for(
    app: FastAPI,
    documented: tuple[Agent, dict[str, Any]],
    web: FakeWeb,
    answer: Callable[[], httpx2.Response],
) -> None:
    agent, tokens = documented
    web.answer = answer

    # Also when the limit on asking is reached, and when the site then goes down.
    for _ in range(5):
        assert refused(await agent.refresh(tokens["refresh_token"]), "invalid_client", 401)
    web.answer = _unreachable
    assert refused(await agent.refresh(tokens["refresh_token"]), "invalid_client", 401)
    assert (await agent.revoke(tokens["refresh_token"])).status_code == 401

    # Its site vouches for it again.
    web.answer = json_answer
    app.state.rate_limits.client_document_each = RateLimiter(3, 60)
    assert (await agent.refresh(tokens["refresh_token"])).status_code == 200
    async with system_db() as db:
        assert await db.scalar(select(OAuthClient.document_refused_at)) is None


async def test_a_name_that_now_leads_inside_is_no_outage(
    documented: tuple[Agent, dict[str, Any]], web: FakeWeb
) -> None:
    agent, tokens = documented
    web.addresses = ["10.0.0.5"]

    assert refused(await agent.refresh(tokens["refresh_token"]), "invalid_client", 401)


async def test_a_changed_document_is_the_one_that_counts(
    documented: tuple[Agent, dict[str, Any]], web: FakeWeb, clock: FakeClock
) -> None:
    agent, tokens = documented
    web.answer = lambda: json_answer(
        document(client_name="Renamed", redirect_uris=["https://agent.example/new"])
    )
    tokens = (await agent.refresh(tokens["refresh_token"])).json()
    clock.advance(minutes=61)
    web.answer = _unreachable

    assert (await agent.refresh(tokens["refresh_token"])).status_code == 200
    async with system_db() as db:
        assert await db.scalar(select(OAuthClient.redirect_uris)) == ["https://agent.example/new"]


async def test_an_agent_never_seen_is_unknown_during_an_outage(
    api: httpx2.AsyncClient, web: FakeWeb
) -> None:
    web.answer = _unreachable

    assert refused(await Agent(api, DOCUMENT_URL).refresh("x"), "invalid_client", 401)
