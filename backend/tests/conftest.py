import json
import os
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from gymtracker.config import Settings
from gymtracker.db.engine import async_url, dispose_engine, init_engine, system_db
from gymtracker.exercises.seed import load_custom_exercises, load_library, load_substitutions
from gymtracker.main import create_app
from gymtracker.mcp_server import server as mcp_server
from gymtracker.users.models import User
from mcp_support import NEW, Caller, add_probes, running
from oauth_support import registered_agent

# The dev compose database (and the CI service) from `deploy/`. `gymtracker` is the owner role
# and is used only to migrate and to set up and clean the test database. `gymtracker_app` is the
# role the API uses, created by `db/roles.sql`. Both passwords are throwaway values.
# Every run rebuilds the database, so two checkouts tested at once need a copy of the services
# each: start a second one on other ports and name them here.
DB_PORT = int(os.environ.get("GT_TEST_DB_PORT", "5432"))
SMTP_PORT = int(os.environ.get("GT_TEST_SMTP_PORT", "1025"))
MAILPIT_PORT = int(os.environ.get("GT_TEST_MAILPIT_PORT", "8025"))
TEST_OWNER_URL = f"postgresql://gymtracker:dev@localhost:{DB_PORT}/gymtracker_test"
TEST_APP_URL = f"postgresql://gymtracker_app:dev@localhost:{DB_PORT}/gymtracker_test"
BACKEND_DIR = Path(__file__).resolve().parent.parent


@pytest.fixture
def settings() -> Settings:
    """Settings for tests: explicit values, never read from the environment."""
    return Settings(
        environment="test",
        database_url=TEST_APP_URL,
        database_owner_url=TEST_OWNER_URL,
        public_url="https://testserver",
        secret_key=SecretStr("test-secret-key"),
        # The dev compose's Mailpit catches the mail; tests read it back over its HTTP API.
        email_backend="smtp",
        smtp_host="localhost",
        smtp_port=SMTP_PORT,
        smtp_starttls=False,
        smtp_from_address="gymtracker@example.org",
    )


@pytest.fixture
def client(settings: Settings) -> TestClient:
    # https base URL so Secure cookies round-trip in later tasks (ruling R4).
    return TestClient(
        create_app(settings, maintenance_interval_s=None), base_url="https://testserver"
    )


@pytest.fixture(scope="session")
def db_url() -> str:
    """Migrate the test database from scratch once per session; returns the app role's URL."""
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", TEST_OWNER_URL)
    # Going down first means an edited migration is always exercised, not skipped.
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    return TEST_APP_URL


@pytest.fixture
async def owner_engine(db_url: str) -> AsyncIterator[AsyncEngine]:
    """Engine for the owner role, for test setup that must bypass the app role's limits."""
    engine = create_async_engine(async_url(TEST_OWNER_URL))
    yield engine
    await engine.dispose()


@pytest.fixture(autouse=True)
async def _clean_database(db_url: str, owner_engine: AsyncEngine) -> AsyncIterator[None]:
    """Empty every table before each test, and point the app engine at the test database.

    Tests that do not need the database still pay for this, which keeps the fixture simple.
    """
    async with owner_engine.begin() as conn:
        tables = (
            await conn.execute(
                text(
                    "SELECT string_agg(quote_ident(tablename), ', ') FROM pg_tables "
                    "WHERE schemaname = 'public' AND tablename <> 'alembic_version'"
                )
            )
        ).scalar_one()
        await conn.execute(text(f"TRUNCATE {tables} CASCADE"))
    init_engine(db_url)
    yield
    await dispose_engine()


MakeUser = Callable[..., Awaitable[User]]


@pytest.fixture
def make_user() -> MakeUser:
    async def _make_user(email: str | None = None) -> User:
        async with system_db() as db:
            user = User(email=email or f"user-{uuid4().hex[:8]}@example.org")
            db.add(user)
            await db.flush()
            await db.refresh(user)
        return user

    return _make_user


@pytest.fixture
async def two_users(make_user: MakeUser) -> tuple[User, User]:
    return await make_user("a@example.org"), await make_user("b@example.org")


MAILPIT_API = f"http://localhost:{MAILPIT_PORT}/api/v1"
TOKEN_IN_LINK = re.compile(r"/auth/verify#token=([A-Za-z0-9_-]+)")


class Mailbox:
    """Reads the mail the app sent, through Mailpit's HTTP API."""

    async def clear(self) -> None:
        async with httpx2.AsyncClient() as http:
            (await http.delete(f"{MAILPIT_API}/messages")).raise_for_status()

    async def last_token(self, to: str) -> str:
        """The sign-in token in the newest mail sent to `to`."""
        async with httpx2.AsyncClient() as http:
            found = await http.get(f"{MAILPIT_API}/search", params={"query": f"to:{to}"})
            found.raise_for_status()
            messages = found.json()["messages"]
            assert messages, f"no mail for {to}"
            message = await http.get(f"{MAILPIT_API}/message/{messages[0]['ID']}")
            message.raise_for_status()
        match = TOKEN_IN_LINK.search(message.json()["Text"])
        assert match, "no sign-in link in the mail"
        return match.group(1)

    async def count(self, to: str) -> int:
        async with httpx2.AsyncClient() as http:
            found = await http.get(f"{MAILPIT_API}/search", params={"query": f"to:{to}"})
        return int(found.json()["messages_count"])


@pytest.fixture
async def mailbox() -> Mailbox:
    box = Mailbox()
    await box.clear()
    return box


class FakeClock:
    """A settable clock, so expiry tests are deterministic."""

    def __init__(self) -> None:
        self.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.current

    def advance(self, **delta: float) -> None:
        self.current += timedelta(**delta)


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def app(settings: Settings, clock: FakeClock) -> FastAPI:
    return create_app(settings, now=clock, maintenance_interval_s=None)


@pytest.fixture
async def api(app: FastAPI) -> AsyncIterator[httpx2.AsyncClient]:
    """An async client on the app's own event loop (asyncpg connections are loop-bound).

    The cookie jar persists between calls, like a browser. The https base URL lets Secure
    cookies round-trip (ruling R4).
    """
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 50000))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        yield http


SignIn = Callable[[httpx2.AsyncClient, str], Awaitable[dict[str, Any]]]


@pytest.fixture
def sign_in(mailbox: Mailbox) -> SignIn:
    """Run the whole email flow for `email`; returns the `Me` body. The client keeps the cookie."""

    async def _sign_in(http: httpx2.AsyncClient, email: str) -> dict[str, Any]:
        started = await http.post("/api/v1/auth/email/start", json={"email": email})
        assert started.status_code == 202
        token = await mailbox.last_token(email)
        verified = await http.post("/api/v1/auth/email/verify", json={"token": token})
        assert verified.status_code == 200, verified.text
        body: dict[str, Any] = verified.json()
        return body

    return _sign_in


SignedInClient = Callable[[str], Awaitable[httpx2.AsyncClient]]


@pytest.fixture
async def signed_in_client(app: FastAPI, sign_in: SignIn) -> AsyncIterator[SignedInClient]:
    """Make a client of its own (its own cookie jar) signed in as `email`.

    It sends the session's CSRF token on every request, so tests can call write routes directly.
    """
    clients: list[httpx2.AsyncClient] = []

    async def _make(email: str) -> httpx2.AsyncClient:
        transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 50000))
        http = httpx2.AsyncClient(transport=transport, base_url="https://testserver")
        clients.append(http)
        me = await sign_in(http, email)
        http.headers["X-CSRF-Token"] = me["csrf_token"]
        return http

    yield _make
    for http in clients:
        await http.aclose()


@pytest.fixture
async def agents_app(
    settings: Settings, clock: FakeClock, monkeypatch: pytest.MonkeyPatch, _clean_database: None
) -> AsyncIterator[FastAPI]:
    """An app with agents on, started, whose MCP server also has the tools of `mcp_support`."""
    monkeypatch.setattr(mcp_server, "TOOLS", (*mcp_server.TOOLS, add_probes))
    app = create_app(
        settings.model_copy(update={"agents_enabled": True}), now=clock, maintenance_interval_s=None
    )
    async with running(app):
        yield app


ConnectAgent = Callable[..., Awaitable[Caller]]


@pytest.fixture
def connect(api: httpx2.AsyncClient) -> ConnectAgent:
    """`await connect(person, scopes, version)`: a new agent, signed in the real way, with its
    token. The test's `app` must be `agents_app`."""

    async def _connect(
        person: httpx2.AsyncClient, scopes: list[str] | None = None, version: str = NEW
    ) -> Caller:
        tokens = await (await registered_agent(api)).connect(person, scopes)
        return Caller(api, tokens["access_token"], version)

    return _connect


SAMPLE_DATASET = BACKEND_DIR / "tests" / "data" / "free-exercise-sample.json"


@pytest.fixture
def sample_dataset() -> list[dict[str, Any]]:
    """Real records copied from free-exercise-db at the pinned commit (Unlicense)."""
    dataset: list[dict[str, Any]] = json.loads(SAMPLE_DATASET.read_text("utf-8"))
    return dataset


@pytest.fixture
async def seeded_library(owner_engine: AsyncEngine, sample_dataset: list[dict[str, Any]]) -> None:
    """Load the sample records plus our own YAML into the shared library, offline.

    Uses the owner connection, as the real seed does: the app role cannot write shared rows.
    """
    async with async_sessionmaker(owner_engine)() as session, session.begin():
        await load_library(session, sample_dataset, load_custom_exercises(), load_substitutions())


def refusals(caplog: pytest.LogCaptureFixture) -> list[str]:
    """The refusal lines logged so far (`errors.log_refusal`)."""
    lines = [record.getMessage() for record in caplog.records if record.name == "gymtracker.errors"]
    return [line for line in lines if line.startswith("Refused: ")]
