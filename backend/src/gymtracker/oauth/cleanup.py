"""What the maintenance loop removes from the agents' sign-in tables."""

from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, and_, delete, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.db.engine import system_db
from gymtracker.oauth.models import (
    AgentConnection,
    OAuthClient,
    OAuthCode,
    OAuthRequest,
    StoredToken,
)

UNUSED_CLIENT_LIFETIME = timedelta(hours=24)
REQUEST_GRACE = timedelta(minutes=5)


async def lock_sign_ins(db: AsyncSession, user_id: UUID) -> None:
    """Before an account is deleted: wait for its agents' calls under way, and hold up new ones.

    Those lock a request or a connection, and then need the person's row, for the security log.
    Deleting the person locks that row first. Without this, each could wait for the other.
    """
    for table in (OAuthRequest, AgentConnection):  # in the order a sign-in takes them
        await db.execute(select(table.id).where(table.user_id == user_id).with_for_update())


async def people_with_agents() -> list[UUID]:
    """Everyone who ever let an agent in."""
    async with system_db() as db:
        return list(await db.scalars(select(AgentConnection.user_id).distinct()))


async def prune_expired_sign_ins(db: AsyncSession, now: datetime) -> None:
    """Expired codes, tokens and requests, then the clients nobody connected.

    A request may be approved in its last second, and deleting it would delete its code too. So it
    stays a few minutes longer than its code can. A client stays for good once someone connected
    it, also when they disconnected since. Agents may register anew for every connection, so the
    rest goes a day after it registered, or a day after its document ran out.
    """
    await db.execute(delete(OAuthCode).where(OAuthCode.expires_at <= now))
    await db.execute(delete(StoredToken).where(StoredToken.expires_at <= now))
    await db.execute(delete(OAuthRequest).where(OAuthRequest.expires_at <= now - REQUEST_GRACE))
    connected = exists().where(AgentConnection.oauth_client_id == OAuthClient.id)
    asking = exists().where(OAuthRequest.oauth_client_id == OAuthClient.id)
    await db.execute(
        delete(OAuthClient).where(_unused_since(now - UNUSED_CLIENT_LIFETIME), ~connected, ~asking)
    )


def _unused_since(limit: datetime) -> ColumnElement[bool]:
    return or_(
        and_(OAuthClient.kind == "dcr", OAuthClient.created_at <= limit),
        and_(OAuthClient.kind == "cimd", OAuthClient.metadata_expires_at <= limit),
    )
