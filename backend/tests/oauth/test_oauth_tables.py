"""The sign-in tables of agents: what they hold together, what is cleaned up, and the migration."""

import asyncio
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import Connection, func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from conftest import BACKEND_DIR, TEST_OWNER_URL, FakeClock, MakeUser
from gymtracker.audit.service import AuditAction, record
from gymtracker.db.base import Base
from gymtracker.db.engine import async_url, system_db
from gymtracker.demo.service import run_maintenance
from gymtracker.oauth.models import (
    AgentConnection,
    OAuthClient,
    OAuthCode,
    OAuthRequest,
    StoredToken,
)
from gymtracker.users.delete import hard_delete_user
from gymtracker.users.models import User

DAY = timedelta(days=1)
TABLES = ["agent_connections", "oauth_clients", "oauth_codes", "oauth_requests", "oauth_tokens"]


def client(at: datetime, *, kind: str = "dcr", expires: datetime | None = None) -> OAuthClient:
    return OAuthClient(
        id=uuid4(),
        client_id=str(uuid4()),
        kind=kind,
        name="Example Agent",
        redirect_uris=["https://agent.example/callback"],
        metadata_expires_at=expires,
        created_at=at,
    )


def connection(user: UUID, of: OAuthClient, **changes: Any) -> AgentConnection:
    fields = {"id": uuid4(), "user_id": user, "oauth_client_id": of.id, "scopes": ["history:read"]}
    return AgentConnection(**(fields | changes))


def request(of: OAuthClient, expires: datetime, user: UUID | None = None) -> OAuthRequest:
    return OAuthRequest(
        id=uuid4(),
        oauth_client_id=of.id,
        user_id=user,
        redirect_uri="https://agent.example/callback",
        scopes=["history:read"],
        state="s",
        code_challenge="c",
        resource="https://testserver/mcp",
        expires_at=expires,
    )


def code(name: str, of: OAuthRequest, to: AgentConnection, expires: datetime) -> OAuthCode:
    return OAuthCode(
        code_hash=name.encode(), request_id=of.id, connection_id=to.id, expires_at=expires
    )


def token(name: str, to: AgentConnection, expires: datetime) -> StoredToken:
    return StoredToken(
        token_hash=name.encode(),
        kind="access",
        connection_id=to.id,
        family_id=uuid4(),
        resource="https://testserver/mcp",
        expires_at=expires,
    )


async def save(*rows: Base) -> None:
    """One after the other, so a row's parent is there first."""
    async with system_db() as db:
        for row in rows:
            db.add(row)
            await db.flush()


async def left(model: type[Base]) -> int:
    async with system_db() as db:
        return await db.scalar(select(func.count()).select_from(model)) or 0


async def test_cleanup_keeps_what_is_still_needed(clock: FakeClock, make_user: MakeUser) -> None:
    now, user = clock(), (await make_user()).id
    past, soon = now - timedelta(seconds=1), now + timedelta(minutes=1)
    long_past = now - timedelta(minutes=5)
    connected, asking = client(now - 9 * DAY), client(now - 9 * DAY)
    link = connection(user, connected)
    waiting, old = request(asking, soon), request(connected, long_past)
    almost, unanswered = request(connected, past), request(connected, past)
    await save(connected, asking, link, waiting, old, almost, unanswered)
    await save(code("spent", old, link, past), code("live", almost, link, soon))
    await save(token("spent", link, past), token("live", link, soon))

    async with system_db() as db:
        await run_maintenance(db, now)

    async with system_db() as db:
        assert set(await db.scalars(select(OAuthClient.id))) == {connected.id, asking.id}
        # `almost` ran out just now: it may have been approved in its last second.
        assert set(await db.scalars(select(OAuthRequest.id))) == {
            waiting.id,
            almost.id,
            unanswered.id,
        }
        assert set(await db.scalars(select(OAuthCode.code_hash))) == {b"live"}
        assert set(await db.scalars(select(StoredToken.token_hash))) == {b"live"}
    assert await left(AgentConnection) == 1


async def test_cleanup_of_clients_nobody_connected(clock: FakeClock) -> None:
    now = clock()
    fresh = client(now - DAY + timedelta(minutes=1))
    kept_document = client(now - 9 * DAY, kind="cimd", expires=now - DAY + timedelta(minutes=1))
    await save(
        fresh,
        kept_document,
        client(now - DAY),
        client(now - 9 * DAY, kind="cimd", expires=now - DAY),
    )

    async with system_db() as db:
        await run_maintenance(db, now)

    async with system_db() as db:
        assert set(await db.scalars(select(OAuthClient.id))) == {fresh.id, kept_document.id}


async def test_a_failure_here_does_not_stop_the_other_housekeeping(
    clock: FakeClock, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch, caplog: Any
) -> None:
    """Someone may connect an agent at the moment its unused client is deleted."""

    async def fails(db: Any, _: datetime) -> None:
        await db.execute(text("INSERT INTO oauth_codes (code_hash) VALUES ('ada@example.org')"))

    demo = await make_user("demo-old@demo.invalid")
    async with system_db() as db:
        await db.execute(
            update(User).where(User.id == demo.id).values(is_demo=True, demo_expires_at=clock())
        )
    monkeypatch.setattr("gymtracker.demo.service.prune_expired_sign_ins", fails)

    async with system_db() as db:
        await run_maintenance(db, clock())

    assert await left(User) == 0
    assert "Cleaning up agent sign-ins failed: IntegrityError" in caplog.messages
    assert "ada@" not in caplog.text


async def test_a_disconnected_agent_stays_known(clock: FakeClock, make_user: MakeUser) -> None:
    """Changes it made name the connection, so its client must outlive it."""
    now = clock()
    agent = client(now - 9 * DAY)
    await save(agent, connection((await make_user()).id, agent, revoked_at=now - 5 * DAY))

    async with system_db() as db:
        await run_maintenance(db, now)

    assert await left(OAuthClient) == await left(AgentConnection) == 1


async def test_everything_of_a_person_goes_with_the_account(
    clock: FakeClock, make_user: MakeUser
) -> None:
    now = clock()
    ada, bob = await make_user("ada@example.org"), await make_user("bob@example.org")
    agent = client(now)
    await save(agent)
    for name, user in (("ada", ada), ("bob", bob)):
        link, asked = connection(user.id, agent), request(agent, now + DAY, user.id)
        await save(link, asked, code(name, asked, link, now + DAY), token(name, link, now + DAY))

    async with system_db() as db:
        await hard_delete_user(db, ada.id, "ada@example.org")

    for model in (AgentConnection, OAuthRequest, OAuthCode, StoredToken, OAuthClient):
        assert await left(model) == 1
    async with system_db() as db:
        assert await db.scalar(select(AgentConnection.user_id)) == bob.id
        assert await db.scalar(select(StoredToken.token_hash)) == b"bob"


@pytest.mark.parametrize("held", [OAuthRequest, AgentConnection])
async def test_deleting_the_account_waits_for_a_sign_in_under_way(
    clock: FakeClock, make_user: MakeUser, held: type[Any]
) -> None:
    """A sign-in locks its request or connection, and then needs the person's row for the security
    log. Were the person's row locked first here, each would wait for the other."""
    ada, agent = await make_user("ada@example.org"), client(clock())
    await save(agent, connection(ada.id, agent), request(agent, clock() + DAY, ada.id))

    async def delete_account() -> None:
        async with system_db() as db:
            await hard_delete_user(db, ada.id, "ada@example.org")

    async with system_db() as db:
        await db.execute(select(held).with_for_update())
        deleting = asyncio.create_task(delete_account())
        await asyncio.sleep(0.3)
        await record(db, AuditAction.agent_revoked, actor=ada.id)
    await deleting

    assert await left(User) == await left(AgentConnection) == await left(OAuthRequest) == 0


async def test_one_live_connection_for_a_person_and_an_agent(
    clock: FakeClock, two_users: tuple[Any, Any]
) -> None:
    ada, bob = two_users
    agent = client(clock())
    await save(agent, connection(ada.id, agent, revoked_at=clock()), connection(ada.id, agent))
    await save(connection(bob.id, agent))

    with pytest.raises(IntegrityError):
        await save(connection(ada.id, agent))


async def test_a_client_with_a_connection_cannot_be_deleted(
    clock: FakeClock, make_user: MakeUser
) -> None:
    agent = client(clock())
    await save(agent, connection((await make_user()).id, agent))

    with pytest.raises(IntegrityError):
        async with system_db() as db:
            await db.execute(text("DELETE FROM oauth_clients"))


@pytest.mark.parametrize("wrong", ["kind of client", "kind of token"])
async def test_kinds_are_a_closed_list(clock: FakeClock, make_user: MakeUser, wrong: str) -> None:
    agent = client(clock())
    link = connection((await make_user()).id, agent)
    await save(agent, link)
    odd = token("x", link, clock())
    odd.kind = "id"

    with pytest.raises(IntegrityError):
        await save(client(clock(), kind="other") if wrong == "kind of client" else odd)


# --- the migration, on a database of its own ---

SCRATCH = "gymtracker_migration_0008"
SERVER_URL = TEST_OWNER_URL.rsplit("/", 1)[0]


async def _run(url: str, *statements: str) -> list[Any]:
    engine = create_async_engine(async_url(url), isolation_level="AUTOCOMMIT")
    rows: list[Any] = []
    async with engine.connect() as conn:
        for statement in statements:
            result = await conn.execute(text(statement))
            rows = list(result.scalars()) if result.returns_rows else []
    await engine.dispose()
    return rows


@pytest.fixture
def scratch_url() -> Iterator[str]:
    drop = f"DROP DATABASE IF EXISTS {SCRATCH} WITH (FORCE)"
    asyncio.run(_run(f"{SERVER_URL}/postgres", drop, f"CREATE DATABASE {SCRATCH}"))
    yield f"{SERVER_URL}/{SCRATCH}"
    asyncio.run(_run(f"{SERVER_URL}/postgres", drop))


def test_the_migration_goes_up_and_down(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)

    def tables() -> list[str]:
        found = asyncio.run(
            _run(scratch_url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        )
        return sorted(name for name in found if name.startswith(("oauth_", "agent_")))

    command.upgrade(config, "0008")
    assert tables() == TABLES
    command.downgrade(config, "0007")
    assert tables() == []
    command.upgrade(config, "0008")
    assert tables() == TABLES


async def test_models_and_migration_agree(owner_engine: AsyncEngine) -> None:
    def differences(connection: Connection) -> list[Any]:
        from alembic.autogenerate import compare_metadata

        context = MigrationContext.configure(connection, opts={"compare_type": True})
        return [str(d) for d in compare_metadata(context, Base.metadata)]

    async with owner_engine.connect() as conn:
        found = await conn.run_sync(differences)

    assert [each for each in found if any(table in each for table in TABLES)] == []
