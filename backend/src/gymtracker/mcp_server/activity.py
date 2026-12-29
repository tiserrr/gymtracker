"""What each agent did: a line per tool call, for the person to read (spec §9.8).

Which tool, when, and whether it worked. Never what the agent sent or got.
"""

import logging
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ForeignKey, Index, delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base
from gymtracker.db.engine import user_db
from gymtracker.oauth.cleanup import people_with_agents
from gymtracker.oauth.grants import AccessGrant
from gymtracker.users.export import register_exporter

logger = logging.getLogger(__name__)

KEEP_LINES = timedelta(days=90)
# For one person. At 120 calls a minute an agent could otherwise fill the disk in 90 days.
MOST_LINES = 20_000


class AgentActivity(Base):
    """One tool call. Under row-level security, unlike the tables agents sign in with."""

    __tablename__ = "agent_activity"
    __table_args__ = (Index("ix_agent_activity_user_id_at", "user_id", "at"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    # No foreign key: the row goes with the connection, which goes with the account. A second one
    # would lock the person's row as well, and could deadlock with deleting the account.
    user_id: Mapped[UUID]
    connection_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_connections.id", ondelete="CASCADE"), index=True
    )
    tool: Mapped[str]
    at: Mapped[datetime]
    ok: Mapped[bool]
    error_code: Mapped[str | None]
    # What the call made. No foreign keys: a plan or workout may be deleted, and the line stays.
    plan_revision_id: Mapped[UUID | None]
    session_id: Mapped[UUID | None]


async def write_line(
    grant: AccessGrant,
    *,
    tool: str,
    at: datetime,
    error_code: str | None,
    plan_revision_id: UUID | None,
    session_id: UUID | None,
) -> None:
    """In a transaction of its own, so that a failed call has a line too.

    Never raises: by now the change is made, and an agent told that it failed would make it again.
    """
    try:
        async with user_db(grant.user_id) as db:
            db.add(
                AgentActivity(
                    user_id=grant.user_id,
                    connection_id=grant.connection_id,
                    tool=tool,
                    at=at,
                    ok=error_code is None,
                    error_code=error_code,
                    plan_revision_id=plan_revision_id,
                    session_id=session_id,
                )
            )
    except Exception as error:
        logger.error("Agent activity not written: %s", type(error).__name__)


async def prune_activity(now: datetime) -> None:
    """Lines older than 90 days, and the oldest of anyone who has too many.

    Row-level security shows these rows to their person only, so it goes person by person, each in
    a short transaction. Trouble with one does not keep the lines of the others.
    """
    for user_id in await people_with_agents():
        try:
            async with user_db(user_id) as db:
                await _prune_one(db, now)
        except Exception as error:
            logger.error("Agent activity of one person not cleaned up: %s", type(error).__name__)


async def _prune_one(db: AsyncSession, now: datetime) -> None:
    await db.execute(delete(AgentActivity).where(AgentActivity.at <= now - KEEP_LINES))
    newest_first = select(AgentActivity.at).order_by(AgentActivity.at.desc())
    oldest_kept = await db.scalar(newest_first.offset(MOST_LINES - 1).limit(1))
    if oldest_kept is not None:
        await db.execute(delete(AgentActivity).where(AgentActivity.at < oldest_kept))


async def _export(session: AsyncSession) -> list[dict[str, Any]]:
    rows = await session.execute(
        select(
            AgentActivity.connection_id,
            AgentActivity.tool,
            AgentActivity.at,
            AgentActivity.ok,
            AgentActivity.error_code,
            AgentActivity.plan_revision_id,
            AgentActivity.session_id,
        ).order_by(AgentActivity.at)
    )
    return [dict(row._mapping) for row in rows]


register_exporter("agent_activity", _export)
