"""Migration 0007 on a database of its own: existing plans keep their start, both ways.

Alembic runs its own event loop, so this test is synchronous and runs each statement in a
short loop of its own.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from conftest import BACKEND_DIR, TEST_OWNER_URL
from gymtracker.db.engine import async_url

SCRATCH = "gymtracker_migration_0007"
SERVER_URL = TEST_OWNER_URL.rsplit("/", 1)[0]
NOV_1 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)


def run_sql(url: str, statements: list[tuple[str, dict[str, Any]]]) -> list[Any]:
    """Run statements as the owner role (autocommit, so CREATE DATABASE works); the last rows."""

    async def _run() -> list[Any]:
        engine = create_async_engine(async_url(url), isolation_level="AUTOCOMMIT")
        rows: list[Any] = []
        async with engine.connect() as conn:
            for sql, params in statements:
                result = await conn.execute(text(sql), params)
                rows = list(result.all()) if result.returns_rows else []
        await engine.dispose()
        return rows

    return asyncio.run(_run())


@pytest.fixture
def scratch_url() -> Iterator[str]:
    drop: tuple[str, dict[str, Any]] = (f"DROP DATABASE IF EXISTS {SCRATCH} WITH (FORCE)", {})
    run_sql(f"{SERVER_URL}/postgres", [drop, (f"CREATE DATABASE {SCRATCH}", {})])
    yield f"{SERVER_URL}/{SCRATCH}"
    run_sql(f"{SERVER_URL}/postgres", [drop])


def test_migration_keeps_existing_plans(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)
    command.upgrade(config, "0006")
    user = uuid4()
    setup: list[tuple[str, dict[str, Any]]] = [
        ("INSERT INTO users (id, email) VALUES (:id, 'a@example.org')", {"id": user})
    ]
    for active in (True, False):
        setup.append(
            (
                "INSERT INTO plans (user_id, is_active, created_at) VALUES (:u, :a, :c)",
                {"u": user, "a": active, "c": NOV_1},
            )
        )
    run_sql(scratch_url, setup)

    def followed() -> dict[bool, datetime | None]:
        rows = run_sql(scratch_url, [("SELECT is_active, followed_since FROM plans", {})])
        return {active: since for active, since in rows}

    command.upgrade(config, "0007")
    assert followed() == {True: NOV_1, False: None}

    command.downgrade(config, "0006")
    command.upgrade(config, "0007")
    assert followed() == {True: NOV_1, False: None}
