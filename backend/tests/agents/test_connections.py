"""The person's agents: listed, their permissions taken away but never given back, and
disconnected for good."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from sqlalchemy import delete, func, select

from conftest import FakeClock, SignedInClient, refusals
from gymtracker.audit.models import AuditLog
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.main import create_app
from gymtracker.mcp_server import auth, server
from gymtracker.oauth.grants import signed_in
from gymtracker.oauth.models import AgentConnection, OAuthCode, StoredToken
from mcp_support import Caller, add_probes, error_text, running
from oauth_support import DOCUMENT_URL, Agent, FakeWeb, document, json_answer, registered_agent

CONNECTIONS = "/api/v1/agents/connections"
ACTIVITY = "/api/v1/agents/activity"
READ, EDIT, LOG = "history:read", "plans:write", "workouts:write"
ALL = [READ, EDIT, LOG]


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb()


@pytest.fixture
async def app(
    settings: Settings,
    clock: FakeClock,
    web: FakeWeb,
    monkeypatch: pytest.MonkeyPatch,
    _clean_database: None,
) -> Any:
    monkeypatch.setattr(server, "TOOLS", (*server.TOOLS, add_probes))
    app = create_app(
        settings.model_copy(update={"agents_enabled": True}),
        now=clock,
        document_transport=web,
        resolve_document_host=web.resolve_host,
        maintenance_interval_s=None,
    )
    async with running(app):
        yield app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.fixture
async def ben(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ben@example.org")


async def listed(person: httpx2.AsyncClient) -> list[dict[str, Any]]:
    answer = await person.get(CONNECTIONS)
    assert answer.status_code == 200, answer.text
    found: list[dict[str, Any]] = answer.json()["connections"]
    return found


async def only(person: httpx2.AsyncClient) -> str:
    [connection] = await listed(person)
    connection_id: str = connection["id"]
    return connection_id


async def narrow(
    person: httpx2.AsyncClient, connection_id: str, scopes: list[str]
) -> httpx2.Response:
    return await person.patch(f"{CONNECTIONS}/{connection_id}", json={"scopes": scopes})


async def audited(action: str) -> list[tuple[UUID | None, str | None, Any]]:
    async with system_db() as db:
        rows = await db.scalars(select(AuditLog).where(AuditLog.action == action))
        return [(row.actor_user_id, row.target, row.meta) for row in rows]


async def id_of(person: httpx2.AsyncClient) -> UUID:
    return UUID((await person.get("/api/v1/auth/me")).json()["id"])


async def while_locked(*calls: Callable[[], Awaitable[Any]]) -> list[Any]:
    """Starts the calls while the connection is locked, so all are under way, in this order."""
    async with system_db() as db:
        await db.execute(select(AgentConnection).with_for_update())
        tasks = []
        for call in calls:
            tasks.append(asyncio.ensure_future(call()))
            await asyncio.sleep(0.2)
    return await asyncio.gather(*tasks)


# --- The list -------------------------------------------------------------------------------


async def test_nothing_connected_gives_the_address_to_copy(ada: httpx2.AsyncClient) -> None:
    answer = await ada.get(CONNECTIONS)

    assert answer.json() == {"address": "https://testserver/mcp", "connections": []}


async def test_a_connection_says_who_what_and_when(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, clock: FakeClock
) -> None:
    tokens = await Agent(api, DOCUMENT_URL).connect(ada)
    clock.advance(minutes=10)
    [connection] = await listed(ada)
    connected = (clock() - timedelta(minutes=10)).isoformat().replace("+00:00", "Z")
    assert connection == {
        "id": connection["id"],
        "name": "Example Agent",
        "host": "agent.example",
        "scopes": ALL,
        "connected_at": connected,
        "last_used_at": None,
        "signed_in": True,
    }

    await Caller(api, tokens["access_token"]).call("probe_whoami")

    [connection] = await listed(ada)
    assert connection["last_used_at"] == clock().isoformat().replace("+00:00", "Z")


async def test_an_app_nobody_vouches_for_has_no_address(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    await (await registered_agent(api)).connect(ada)

    [connection] = await listed(ada)

    assert (connection["name"], connection["host"]) == ("Example Agent", None)


async def test_an_app_without_a_name(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, web: FakeWeb
) -> None:
    web.answer = lambda: json_answer(document(client_name=None))
    await Agent(api, DOCUMENT_URL).connect(ada)

    assert (await listed(ada))[0]["name"] is None


async def test_an_agent_that_signed_itself_out_says_so(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api)
    phone, laptop = await agent.connect(ada), await agent.connect(ada)

    await agent.revoke(phone["refresh_token"])
    assert [c["signed_in"] for c in await listed(ada)] == [True]
    await agent.revoke(laptop["refresh_token"])
    assert [c["signed_in"] for c in await listed(ada)] == [False]

    await agent.connect(ada)
    assert [c["signed_in"] for c in await listed(ada)] == [True]


async def test_an_agent_that_stayed_away_too_long_is_signed_out(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, clock: FakeClock
) -> None:
    await (await registered_agent(api)).connect(ada)
    connection = UUID(await only(ada))
    async with system_db() as db:
        assert await signed_in(db, [connection], clock() + timedelta(days=29)) == {connection}
        assert await signed_in(db, [connection], clock() + timedelta(days=31)) == set()


async def test_only_the_persons_own_that_are_still_connected(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, api: httpx2.AsyncClient, clock: FakeClock
) -> None:
    await (await registered_agent(api)).connect(ada)
    first = await only(ada)
    clock.advance(minutes=1)
    await (await registered_agent(api)).connect(ada)
    await (await registered_agent(api)).connect(ben)

    assert (await listed(ada))[0]["id"] == first  # the oldest first
    assert (await ada.delete(f"{CONNECTIONS}/{first}")).status_code == 204

    assert len(await listed(ada)) == len(await listed(ben)) == 1
    assert (await only(ada)) != first


# --- Taking permissions away ----------------------------------------------------------------


async def test_a_permission_taken_away_is_gone_from_the_next_call(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    tokens = await (await registered_agent(api)).connect(ada)
    agent, connection = Caller(api, tokens["access_token"]), await only(ada)

    answer = await narrow(ada, connection, [READ, LOG])

    assert answer.status_code == 200
    assert answer.json()["scopes"] == [READ, LOG]
    assert (await listed(ada))[0]["scopes"] == [READ, LOG]
    assert "missing_permission" in error_text(await agent.call("probe_write"))
    assert not (await agent.call("probe_whoami")).get("isError")
    # In the security log by its id only: which permissions is the person's business.
    [entry] = await audited("agent_permissions_reduced")
    assert entry == (await id_of(ada), connection, None)


async def test_nothing_comes_back(ada: httpx2.AsyncClient, api: httpx2.AsyncClient) -> None:
    agent = await registered_agent(api)
    tokens = await agent.connect(ada, [READ])
    connection = await only(ada)

    answer = await narrow(ada, connection, ALL)

    assert (answer.status_code, answer.json()["scopes"]) == (200, [READ])
    assert await audited("agent_permissions_reduced") == []  # nothing was changed
    assert (await agent.refresh(tokens["refresh_token"])).json()["scope"] == READ


@pytest.mark.parametrize("scopes", [[], [EDIT], [LOG], [EDIT, LOG], ["rehab:read"]])
async def test_reading_cannot_go_alone_and_nothing_is_not_a_choice(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, scopes: list[str]
) -> None:
    await (await registered_agent(api)).connect(ada)

    answer = await narrow(ada, await only(ada), scopes)

    assert (answer.status_code, answer.json()["error"]["code"]) == (400, "invalid_scopes")
    assert (await listed(ada))[0]["scopes"] == ALL


async def test_two_tabs_at_once_take_away_both(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    """Each tab still shows the permission the other one took away."""
    await (await registered_agent(api)).connect(ada)
    connection = await only(ada)

    answers = await while_locked(
        lambda: narrow(ada, connection, [READ, EDIT]), lambda: narrow(ada, connection, [READ, LOG])
    )

    assert [answer.status_code for answer in answers] == [200, 200]
    assert (await listed(ada))[0]["scopes"] == [READ]


async def test_a_refresh_at_the_same_time_brings_nothing_back(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api)
    tokens = await agent.connect(ada)
    connection = await only(ada)

    _, refreshed = await while_locked(
        lambda: narrow(ada, connection, [READ]), lambda: agent.refresh(tokens["refresh_token"])
    )

    assert refreshed.json()["scope"] == READ
    caller = Caller(api, refreshed.json()["access_token"])
    assert "missing_permission" in error_text(await caller.call("probe_write"))


async def test_a_call_already_let_in_but_not_begun_loses_the_permission_too(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its token was checked before the change, and it waited for its turn."""
    tokens = await (await registered_agent(api)).connect(ada)
    agent, connection, checked = Caller(api, tokens["access_token"]), await only(ada), auth._verify

    async def then_narrowed(token: str, at: Any) -> Any:
        grant = await checked(token, at)
        assert (await narrow(ada, connection, [READ])).status_code == 200
        return grant

    monkeypatch.setattr(auth, "_verify", then_narrowed)

    assert "missing_permission" in error_text(await agent.call("probe_write"))
    assert (await ada.get("/api/v1/me/settings")).json()["units"] == "kg"


async def test_a_call_under_way_is_finished_first(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    tokens = await (await registered_agent(api)).connect(ada)
    agent, connection = Caller(api, tokens["access_token"]), await only(ada)
    call = asyncio.create_task(agent.call("probe_slow"))
    await asyncio.sleep(0.2)

    waiting = [
        asyncio.create_task(narrow(ada, connection, [READ])),
        asyncio.create_task(ada.delete(f"{CONNECTIONS}/{connection}")),
    ]
    await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)

    # What the call changed is there by the time either of them is through.
    assert (await ada.get("/api/v1/me/settings")).json()["units"] == "lb"
    assert not (await call).get("isError")
    changed, gone = await asyncio.gather(*waiting)
    assert changed.status_code in (200, 404)  # whichever came first
    assert gone.status_code == 204


# --- Disconnecting --------------------------------------------------------------------------


async def test_disconnecting_ends_every_token_and_code(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api)
    phone, laptop = await agent.connect(ada), await agent.connect(ada)
    unused = await agent.approved(ada)
    connection = await only(ada)

    answer = await ada.delete(f"{CONNECTIONS}/{connection}")

    assert (answer.status_code, answer.content) == (204, b"")
    assert await listed(ada) == []
    for tokens in (phone, laptop):
        assert (await Caller(api, tokens["access_token"]).send("tools/list")).status_code == 401
        assert (await agent.refresh(tokens["refresh_token"])).status_code == 400
    assert (await agent.exchange(unused)).status_code == 400
    async with system_db() as db:
        live = select(func.count()).where(StoredToken.revoked_at.is_(None))
        assert await db.scalar(live) == 0
        assert await db.scalar(select(func.count()).select_from(OAuthCode)) == 0
    assert await audited("agent_revoked") == [(await id_of(ada), connection, None)]


async def test_disconnecting_during_housekeeping(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient, clock: FakeClock
) -> None:
    """Both take codes and tokens, so both must take them in the same order."""
    agent = await registered_agent(api)
    await agent.connect(ada)
    await agent.approved(ada)  # its code is never used
    connection = await only(ada)
    clock.advance(hours=2)

    async with system_db() as db:  # as `prune_expired_sign_ins` does
        await db.execute(delete(OAuthCode).where(OAuthCode.expires_at <= clock()))
        ending = asyncio.create_task(ada.delete(f"{CONNECTIONS}/{connection}"))
        await asyncio.sleep(0.3)
        await db.execute(delete(StoredToken).where(StoredToken.expires_at <= clock()))

    assert (await ending).status_code == 204


async def test_disconnecting_twice_is_harmless(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    await (await registered_agent(api)).connect(ada)
    connection = await only(ada)

    answers = await while_locked(
        *[lambda: ada.delete(f"{CONNECTIONS}/{connection}") for _ in range(2)]
    )
    answers.append(await ada.delete(f"{CONNECTIONS}/{connection}"))

    assert [answer.status_code for answer in answers] == [204] * 3
    assert len(await audited("agent_revoked")) == 1


async def test_a_refresh_at_the_same_time_leaves_no_live_token(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api)
    tokens = await agent.connect(ada)
    connection = await only(ada)

    refreshed, gone = await while_locked(
        lambda: agent.refresh(tokens["refresh_token"]),
        lambda: ada.delete(f"{CONNECTIONS}/{connection}"),
    )

    assert (refreshed.status_code, gone.status_code) == (200, 204)
    new = Caller(api, refreshed.json()["access_token"])
    assert (await new.send("tools/list")).status_code == 401


async def test_connecting_again_starts_anew(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    agent = await registered_agent(api)
    before = await agent.connect(ada, [READ])
    old = await only(ada)
    await ada.delete(f"{CONNECTIONS}/{old}")

    after = await agent.connect(ada)

    assert await only(ada) != old
    assert (await listed(ada))[0]["scopes"] == ALL
    assert (await Caller(api, before["access_token"]).send("tools/list")).status_code == 401
    assert (await Caller(api, after["access_token"]).send("tools/list")).status_code == 200


async def test_an_ended_connection_cannot_be_changed(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    await (await registered_agent(api)).connect(ada)
    connection = await only(ada)
    await ada.delete(f"{CONNECTIONS}/{connection}")

    answer = await narrow(ada, connection, [READ])

    assert (answer.status_code, answer.json()["error"]["code"]) == (404, "connection_not_found")


# --- Whose, and when it is there ------------------------------------------------------------


async def test_another_persons_connection_is_not_found(
    ada: httpx2.AsyncClient,
    ben: httpx2.AsyncClient,
    api: httpx2.AsyncClient,
    caplog: pytest.LogCaptureFixture,
) -> None:
    tokens = await (await registered_agent(api)).connect(ada)
    connection = await only(ada)

    for wanted in (connection, str(uuid4())):
        caplog.clear()
        answers = [
            await narrow(ben, wanted, [READ]),
            await ben.delete(f"{CONNECTIONS}/{wanted}"),
            await ben.get(ACTIVITY, params={"connection_id": wanted}),
        ]
        for answer in answers:
            assert (answer.status_code, answer.json()["error"]["code"]) == (
                404,
                "connection_not_found",
            )
        assert len(refusals(caplog)) == 3

    assert (await listed(ada))[0]["scopes"] == ALL
    assert (await Caller(api, tokens["access_token"]).send("tools/list")).status_code == 200


async def test_a_change_needs_the_csrf_token(
    ada: httpx2.AsyncClient, api: httpx2.AsyncClient
) -> None:
    await (await registered_agent(api)).connect(ada)
    url = f"{CONNECTIONS}/{await only(ada)}"
    del ada.headers["X-CSRF-Token"]

    assert (await ada.patch(url, json={"scopes": [READ]})).status_code == 403
    assert (await ada.delete(url)).status_code == 403
    assert (await listed(ada))[0]["scopes"] == ALL


async def test_a_demo_account_sees_an_empty_page(api: httpx2.AsyncClient) -> None:
    demo = await api.post("/api/v1/demo")
    assert demo.status_code < 300, demo.text

    assert (await api.get(CONNECTIONS)).json()["connections"] == []
    assert (await api.get(ACTIVITY)).json() == {"lines": [], "more": None}


async def test_with_agents_off_the_addresses_are_not_there(
    settings: Settings, clock: FakeClock
) -> None:
    off = create_app(settings, now=clock, maintenance_interval_s=None)
    transport = httpx2.ASGITransport(app=off)
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        for path in (CONNECTIONS, ACTIVITY):
            assert (await http.get(path)).status_code == 404


async def test_signing_out_other_devices_leaves_agents_connected(
    api: httpx2.AsyncClient, ada: httpx2.AsyncClient, signed_in_client: SignedInClient
) -> None:
    laptop = await signed_in_client("ada@example.org")
    agent = await registered_agent(api)
    tokens = await agent.connect(laptop)  # let in from the browser that is signed out now

    assert (await ada.post("/api/v1/auth/logout-others")).json() == {"ended": 1}

    assert (await laptop.get(CONNECTIONS)).status_code == 401
    assert len(await listed(ada)) == 1
    assert (await agent.refresh(tokens["refresh_token"])).status_code == 200
