"""Codes and tokens: given out, exchanged, checked and revoked.

A sign-in gives one code. The code gives an access token (1 hour) and a refresh token (30 days),
and each refresh gives a new pair. All tokens of one sign-in are a family, named after its
request. A code or refresh token that is used a second time was probably copied, and nobody can
tell which of the two users is the thief, so the whole family ends (RFC 9700 §4.14.2). Used
refresh tokens are remembered until they run out, used codes only until the next cleanup, some
minutes later: nobody can use a code without the verifier, which never left the agent.

Whatever makes or revokes tokens first locks the connection. Otherwise a refresh under way could
add a token to a family just after it was revoked. Under the lock everything is read anew.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from mcp.server.auth.provider import TokenError
from mcp.shared.auth import OAuthToken
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.tokens import hash_token, new_token
from gymtracker.oauth.models import (
    AgentConnection,
    OAuthClient,
    OAuthCode,
    OAuthRequest,
    StoredToken,
)
from gymtracker.ratelimit import RateLimits, enforce

ACCESS_LIFETIME = timedelta(hours=1)
REFRESH_LIFETIME = timedelta(days=30)
LAST_USED_STEP = timedelta(minutes=1)


@dataclass(frozen=True)
class AccessGrant:
    """What a call with this token may do, and for whom."""

    user_id: UUID
    connection_id: UUID
    client_name: str | None  # chosen by the agent; some give none
    scopes: frozenset[str]
    resource: str
    expires_at: datetime


# `TokenError`s are returned, not raised: raising would undo the revoking in the same transaction.
def _not_valid() -> TokenError:
    """One answer for unknown, used, run out and revoked."""
    return TokenError("invalid_grant", "It is not valid, or no longer")


def _other_server() -> TokenError:
    return TokenError("invalid_target", "It was granted for another resource")


async def exchange_code(
    db: AsyncSession, code: str, resource: str, at: datetime
) -> OAuthToken | TokenError:
    """The first tokens of a sign-in. The library has checked the agent, address and verifier."""
    code_hash = hash_token(code)
    connection = await _lock_connection(
        db,
        await db.scalar(select(OAuthCode.connection_id).where(OAuthCode.code_hash == code_hash)),
    )
    row = await db.get(OAuthCode, code_hash, with_for_update=True)
    if connection is None or row is None:
        return _not_valid()
    if row.used_at is not None:
        await _revoke_family(db, connection, row.request_id, AuditAction.agent_token_reuse, at)
        return _not_valid()
    if row.expires_at <= at or connection.revoked_at is not None:
        return _not_valid()
    request = await db.get_one(OAuthRequest, row.request_id)
    if request.resource != resource:
        return _other_server()
    row.used_at = at
    return _new_pair(db, connection, request.id, resource, at)


async def refresh(
    db: AsyncSession, token: str, resource: str, at: datetime, limits: RateLimits
) -> OAuthToken | TokenError:
    """A new pair for a refresh token, which is spent by it. 429 if the person's agents refresh
    too often; the token is then still good."""
    token_hash = hash_token(token)
    connection = await _lock_connection(db, await _connection_of(db, token_hash))
    row = await db.get(StoredToken, token_hash, with_for_update=True)
    if connection is None or row is None or row.kind != "refresh":
        return _not_valid()
    if row.used_at is not None:
        await _revoke_family(db, connection, row.family_id, AuditAction.agent_token_reuse, at)
        return _not_valid()
    if row.revoked_at is not None or row.expires_at <= at or connection.revoked_at is not None:
        return _not_valid()
    if row.resource != resource:
        return _other_server()
    enforce((limits.agent_refresh_per_user, str(connection.user_id)))
    row.used_at = at
    return _new_pair(db, connection, row.family_id, resource, at)


async def revoke(db: AsyncSession, token: str, at: datetime) -> None:
    """End the sign-in this token belongs to. Nothing happens if it has ended already."""
    token_hash = hash_token(token)
    connection = await _lock_connection(db, await _connection_of(db, token_hash))
    row = await db.get(StoredToken, token_hash)
    if connection is not None and row is not None:
        await _revoke_family(db, connection, row.family_id, AuditAction.agent_revoked, at)


async def verify_access_token(db: AsyncSession, token: str, at: datetime) -> AccessGrant | None:
    """Who this token stands for, or None. Asked on every call and never kept, so that access
    taken away is gone at once. The caller must compare `resource` with its own address.

    It may write `last_used_at`, which holds up a refresh of the same connection until the
    transaction ends: use a short one, not the one a tool does its work in.
    """
    found = await db.execute(
        select(StoredToken, AgentConnection, OAuthClient.name)
        .join(AgentConnection, AgentConnection.id == StoredToken.connection_id)
        .join(OAuthClient, OAuthClient.id == AgentConnection.oauth_client_id)
        .where(
            StoredToken.token_hash == hash_token(token),
            StoredToken.kind == "access",
            StoredToken.expires_at > at,
            StoredToken.revoked_at.is_(None),
            AgentConnection.revoked_at.is_(None),
        )
    )
    row = found.one_or_none()
    if row is None:
        return None
    stored, connection, client_name = row
    if connection.last_used_at is None or connection.last_used_at <= at - LAST_USED_STEP:
        connection_id = await db.scalar(
            update(AgentConnection)
            .where(AgentConnection.id == connection.id, AgentConnection.revoked_at.is_(None))
            .values(last_used_at=at)
            .returning(AgentConnection.id)
        )
        if connection_id is None:  # ended, or deleted with the account, a moment ago
            return None
    return AccessGrant(
        user_id=connection.user_id,
        connection_id=connection.id,
        client_name=client_name,
        scopes=frozenset(connection.scopes),
        resource=stored.resource,
        expires_at=stored.expires_at,
    )


async def hold_connection(db: AsyncSession, grant: AccessGrant) -> bool:
    """For the transaction a tool works in: its connection cannot end or be deleted before the
    tool is done. False if that has happened already."""
    held = await db.scalar(
        select(AgentConnection.id)
        .where(AgentConnection.id == grant.connection_id, AgentConnection.revoked_at.is_(None))
        .with_for_update(read=True, key_share=True)
    )
    return held is not None


async def _connection_of(db: AsyncSession, token_hash: bytes) -> UUID | None:
    return await db.scalar(
        select(StoredToken.connection_id).where(StoredToken.token_hash == token_hash)
    )


async def _lock_connection(db: AsyncSession, connection_id: UUID | None) -> AgentConnection | None:
    if connection_id is None:
        return None
    return await db.get(AgentConnection, connection_id, with_for_update=True)


def _new_pair(
    db: AsyncSession, connection: AgentConnection, family_id: UUID, resource: str, at: datetime
) -> OAuthToken:
    def store(kind: Literal["access", "refresh"], lifetime: timedelta) -> str:
        token, token_hash = new_token()
        db.add(
            StoredToken(
                token_hash=token_hash,
                kind=kind,
                connection_id=connection.id,
                family_id=family_id,
                resource=resource,
                expires_at=at + lifetime,
            )
        )
        return token

    return OAuthToken(
        access_token=store("access", ACCESS_LIFETIME),
        refresh_token=store("refresh", REFRESH_LIFETIME),
        expires_in=int(ACCESS_LIFETIME.total_seconds()),
        scope=" ".join(connection.scopes),
    )


async def _revoke_family(
    db: AsyncSession, connection: AgentConnection, family_id: UUID, why: AuditAction, at: datetime
) -> None:
    """Logged only if something was still live, so repeating it does not fill the security log."""
    revoked = await db.scalars(
        update(StoredToken)
        .where(StoredToken.family_id == family_id, StoredToken.revoked_at.is_(None))
        .values(revoked_at=at)
        .returning(StoredToken.kind)
    )
    if revoked.all():
        await record(db, why, actor=connection.user_id, target=str(connection.id))
