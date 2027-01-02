"""Migration 0015 on a database of its own: no plan from before is taken for the sample plan."""

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from conftest import BACKEND_DIR, TEST_OWNER_URL
from gymtracker.db.engine import async_url

SCRATCH = "gymtracker_migration_0015"
SERVER_URL = TEST_OWNER_URL.rsplit("/", 1)[0]


def run_sql(url: str, *statements: str) -> list[Any]:
    """Run statements as the owner role (autocommit, so CREATE DATABASE works); the last rows."""

    async def _run() -> list[Any]:
        engine = create_async_engine(async_url(url), isolation_level="AUTOCOMMIT")
        rows: list[Any] = []
        async with engine.connect() as conn:
            for sql in statements:
                result = await conn.execute(text(sql))
                rows = [tuple(row) for row in result] if result.returns_rows else []
        await engine.dispose()
        return rows

    return asyncio.run(_run())


@pytest.fixture
def scratch_url() -> Iterator[str]:
    drop = f"DROP DATABASE IF EXISTS {SCRATCH} WITH (FORCE)"
    run_sql(f"{SERVER_URL}/postgres", drop, f"CREATE DATABASE {SCRATCH}")
    yield f"{SERVER_URL}/{SCRATCH}"
    run_sql(f"{SERVER_URL}/postgres", drop)


def test_plans_from_before_are_not_marked_and_stay(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)
    command.upgrade(config, "0014")
    run_sql(scratch_url, "INSERT INTO users (email) VALUES ('a@example.org')")
    # As the release before writes it, which goes on for a moment during a deploy.
    old_release = "INSERT INTO plans (user_id) SELECT id FROM users"
    run_sql(scratch_url, old_release)

    command.upgrade(config, "0015")
    new = "SELECT is_sample FROM plans"
    assert run_sql(scratch_url, old_release, new) == [(False,), (False,)]

    command.downgrade(config, "0014")
    column = (
        "SELECT 1 FROM information_schema.columns "
        "WHERE table_name = 'plans' AND column_name = 'is_sample'"
    )
    assert run_sql(scratch_url, column) == []
    assert run_sql(scratch_url, "SELECT count(*) FROM plans") == [(2,)]

    command.upgrade(config, "0015")
    assert run_sql(scratch_url, new) == [(False,), (False,)]
