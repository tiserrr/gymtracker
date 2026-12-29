"""Migration 0012 on a database of its own: changes made before it stay as they are, both ways."""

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

SCRATCH = "gymtracker_migration_0012"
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


def test_changes_made_before_have_no_summary_and_stay(scratch_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    config.set_main_option("sqlalchemy.url", scratch_url)
    command.upgrade(config, "0011")
    run_sql(
        scratch_url,
        "INSERT INTO users (email) VALUES ('a@example.org')",
        "INSERT INTO plans (user_id) SELECT id FROM users",
    )
    # As the release before writes it, which goes on for a moment during a deploy.
    old_release = (
        "INSERT INTO plan_revisions (plan_id, user_id, number, actor_kind, actor_label, ops, "
        "inverse_ops, touched_ids, snapshot) SELECT id, user_id, {}, 'user', 'You', '[]', '[]', "
        "'{{}}', '{{}}' FROM plans"
    )
    run_sql(scratch_url, old_release.format(1))

    command.upgrade(config, "0012")
    new = "SELECT number, summary, seen_at FROM plan_revisions ORDER BY number"
    assert run_sql(scratch_url, old_release.format(2), new) == [(1, None, None), (2, None, None)]

    command.downgrade(config, "0011")
    columns = (
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'plan_revisions' AND column_name IN ('summary', 'seen_at')"
    )
    assert run_sql(scratch_url, columns) == []
    assert run_sql(scratch_url, "SELECT count(*) FROM plan_revisions") == [(2,)]

    command.upgrade(config, "0012")
    assert run_sql(scratch_url, new) == [(1, None, None), (2, None, None)]
