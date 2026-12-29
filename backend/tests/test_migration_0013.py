"""Migration 0013 on a database of its own: workouts logged before it count as before, both ways."""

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

SCRATCH = "gymtracker_migration_0013"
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


def test_workouts_from_before_are_of_the_app_and_have_real_times(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)
    command.upgrade(config, "0012")
    run_sql(scratch_url, "INSERT INTO users (email) VALUES ('a@example.org')")
    # As the release before writes it, which goes on for a moment during a deploy.
    old_release = (
        "INSERT INTO workout_sessions (id, user_id, workout_id, workout_name, snapshot, status, "
        "started_at, client_updated_at, server_updated_at) SELECT gen_random_uuid(), id, 'a', "
        "'Day A', '{}', 'finished', now(), now(), now() FROM users"
    )
    run_sql(scratch_url, old_release)

    command.upgrade(config, "0013")
    new = "SELECT logged_by, times_known FROM workout_sessions"
    assert run_sql(scratch_url, old_release, new) == [(None, True), (None, True)]

    command.downgrade(config, "0012")
    columns = (
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'workout_sessions' "
        "AND column_name IN ('logged_by', 'times_known')"
    )
    assert run_sql(scratch_url, columns) == []
    assert run_sql(scratch_url, "SELECT count(*) FROM workout_sessions") == [(2,)]

    command.upgrade(config, "0013")
    assert run_sql(scratch_url, new) == [(None, True), (None, True)]
