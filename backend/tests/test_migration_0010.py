"""Migration 0010 on a database of its own: sign-in links already sent keep working, both ways."""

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

SCRATCH = "gymtracker_migration_0010"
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


def test_links_already_sent_have_no_mark(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)
    command.upgrade(config, "0009")
    # As the release before writes it, which goes on for a moment during a deploy.
    old_release = (
        "INSERT INTO login_tokens (token_hash, email, expires_at) VALUES ('{}', 'a@b.c', now())"
    )
    marks = "SELECT connecting_agent FROM login_tokens ORDER BY token_hash"
    run_sql(scratch_url, old_release.format("1"))

    command.upgrade(config, "0010")
    assert run_sql(scratch_url, old_release.format("2"), marks) == [(False,), (False,)]

    command.downgrade(config, "0009")
    columns = "SELECT 1 FROM information_schema.columns WHERE column_name = 'connecting_agent'"
    assert run_sql(scratch_url, columns) == []
    assert run_sql(scratch_url, "SELECT count(*) FROM login_tokens") == [(2,)]

    command.upgrade(config, "0010")
    assert run_sql(scratch_url, marks) == [(False,), (False,)]
