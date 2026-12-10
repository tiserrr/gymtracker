from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from gymtracker.config import Settings
from gymtracker.db.engine import async_url, dispose_engine, init_engine, system_db
from gymtracker.main import create_app
from gymtracker.users.models import User

# The dev compose database (and the CI service) from `deploy/`. `gymtracker` is the owner role
# and is used only to migrate and to set up and clean the test database. `gymtracker_app` is the
# role the API uses, created by `db/roles.sql`. Both passwords are throwaway values.
TEST_OWNER_URL = "postgresql://gymtracker:dev@localhost:5432/gymtracker_test"
TEST_APP_URL = "postgresql://gymtracker_app:dev@localhost:5432/gymtracker_test"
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
        email_backend="console",
    )


@pytest.fixture
def client(settings: Settings) -> TestClient:
    # https base URL so Secure cookies round-trip in later tasks (ruling R4).
    return TestClient(create_app(settings), base_url="https://testserver")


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
