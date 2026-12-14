"""Alembic environment: runs migrations as the owner role over an async connection."""

import asyncio

from alembic import context
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine

from gymtracker.config import get_settings
from gymtracker.db.base import Base
from gymtracker.db.engine import async_url

config = context.config
target_metadata = Base.metadata


def _owner_url() -> str:
    # Tests point Alembic at the test database by setting this option; otherwise use settings.
    return config.get_main_option("sqlalchemy.url") or get_settings().database_owner_url


def _run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def _run_online() -> None:
    engine = create_async_engine(async_url(_owner_url()))
    async with engine.connect() as connection:
        await connection.run_sync(_run_migrations)
    await engine.dispose()


asyncio.run(_run_online())
