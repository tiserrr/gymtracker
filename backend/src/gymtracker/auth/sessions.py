"""Sessions: a random cookie value whose hash is stored, with a 30-day sliding expiry."""

from datetime import datetime, timedelta
from uuid import UUID

from fastapi import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.models import AuthSession
from gymtracker.auth.tokens import hash_token, new_token
from gymtracker.users.models import User

COOKIE_NAME = "gt_session"
SESSION_LIFETIME = timedelta(days=30)
# A session is pushed out to a full 30 days again at most this often, to avoid a write per request.
SLIDE_AFTER = timedelta(hours=1)
MAX_USER_AGENT = 255


async def create_session(
    db: AsyncSession, user: User, *, provider: str, now: datetime, user_agent: str | None
) -> str:
    """Start a session and audit the sign-in. Returns the cookie value (never stored)."""
    token, token_hash = new_token()
    csrf_token, _ = new_token()
    db.add(
        AuthSession(
            user_id=user.id,
            token_hash=token_hash,
            csrf_token=csrf_token,
            created_at=now,
            last_seen_at=now,
            expires_at=now + SESSION_LIFETIME,
            user_agent=user_agent[:MAX_USER_AGENT] if user_agent else None,
        )
    )
    await record(db, AuditAction.sign_in, actor=user.id, meta={"provider": provider})
    return token


async def find_live_session(
    db: AsyncSession, token: str, now: datetime
) -> tuple[AuthSession, User] | None:
    """The session and its user for a cookie value, or None if unknown, expired or deleted."""
    row = (
        await db.execute(
            select(AuthSession, User)
            .join(User, User.id == AuthSession.user_id)
            .where(AuthSession.token_hash == hash_token(token))
        )
    ).one_or_none()
    if row is None:
        return None
    session, user = row
    if session.expires_at <= now or user.deleted_at is not None:
        return None
    return session, user


def slide(session: AuthSession, now: datetime) -> bool:
    """Extend a session that has been idle for over an hour. True if it was extended."""
    if now - session.last_seen_at <= SLIDE_AFTER:
        return False
    session.last_seen_at = now
    session.expires_at = now + SESSION_LIFETIME
    return True


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()),
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/", secure=True, httponly=True, samesite="lax")


async def end_session(db: AsyncSession, token: str, user_id: UUID) -> None:
    """Delete the session for a cookie value and audit the sign-out."""
    found = await db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_token(token)))
    if found is not None:
        await db.delete(found)
    await record(db, AuditAction.sign_out, actor=user_id)
