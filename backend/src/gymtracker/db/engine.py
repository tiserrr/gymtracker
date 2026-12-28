"""Database access: one async engine, and two ways to open a transaction.

`user_db(user_id)` is the normal path. It tells PostgreSQL who the caller is, so row-level
security (see `rls.py`) only lets that user's rows through.

`system_db()` opens a transaction with no user. Rows protected by row-level security are then
invisible, so it only reaches the identity, agent sign-in and audit tables, which have no
policy. Only `auth/`, `oauth/`, `audit/`, `mcp_server/auth.py`, demo cleanup
and seeding use it.

The engine always connects as the `gymtracker_app` role, which cannot bypass row-level security.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

_engine: AsyncEngine | None = None
_sessionmaker: async_sessionmaker[AsyncSession] | None = None


def async_url(url: str) -> str:
    """Settings hold plain `postgresql://` URLs; SQLAlchemy needs the asyncpg driver named."""
    return url.replace("postgresql://", "postgresql+asyncpg://", 1)


def init_engine(database_url: str) -> None:
    """Create the engine. Called once at startup (and once per test)."""
    global _engine, _sessionmaker
    _engine = create_async_engine(async_url(database_url))
    # expire_on_commit=False keeps loaded objects readable after the transaction ends.
    _sessionmaker = async_sessionmaker(_engine, expire_on_commit=False)


async def dispose_engine() -> None:
    global _engine, _sessionmaker
    if _engine is not None:
        await _engine.dispose()
    _engine = _sessionmaker = None


def _new_session() -> AsyncSession:
    if _sessionmaker is None:
        raise RuntimeError("Database engine not initialised: call init_engine() first")
    return _sessionmaker()


async def set_current_user(session: AsyncSession, user_id: UUID) -> None:
    """Make PostgreSQL treat the rest of this transaction as made by `user_id`."""
    # `true` makes the setting local to the transaction, so a pooled connection
    # never carries one user's id into another request.
    await session.execute(
        text("SELECT set_config('app.user_id', :uid, true)"), {"uid": str(user_id)}
    )


@asynccontextmanager
async def user_db(user_id: UUID) -> AsyncIterator[AsyncSession]:
    """A transaction in which PostgreSQL treats every query as made by `user_id`.

    Commits on normal exit and rolls back if the block raises.
    """
    async with _new_session() as session, session.begin():
        await set_current_user(session, user_id)
        yield session


@asynccontextmanager
async def system_db() -> AsyncIterator[AsyncSession]:
    """A transaction with no user: row-level-security tables return nothing."""
    async with _new_session() as session, session.begin():
        yield session
