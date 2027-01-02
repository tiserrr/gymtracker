"""Sessions: a random cookie value whose hash is stored. One ends 30 days after its last use, and
90 days after the sign-in however often it is used."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from fastapi import FastAPI, Request, Response
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.models import AuthSession, LoginToken
from gymtracker.auth.tokens import hash_token, new_token
from gymtracker.errors import ApiError
from gymtracker.users.models import User

COOKIE_NAME = "gt_session"
SESSION_LIFETIME = timedelta(days=30)
# From the sign-in. A session from before this limit has its `created_at` too, so it counts there.
LONGEST_SIGN_IN = timedelta(days=90)
# A session is pushed out to a full 30 days again at most this often, to avoid a write per request.
SLIDE_AFTER = timedelta(hours=1)
MAX_USER_AGENT = 255


@dataclass(frozen=True)
class NewSession:
    cookie: str  # the cookie value; only its hash is stored
    csrf_token: str


async def create_session(
    db: AsyncSession,
    user: User,
    *,
    provider: str,
    now: datetime,
    user_agent: str | None,
    replacing: str | None,
) -> NewSession:
    """Start a session and audit the sign-in. A deleted account gets `account_deleted` (400).

    `replacing` is the session cookie the browser already sent, if any. Its new cookie will
    overwrite that one, so the old session could never be used again: it is ended now rather
    than left alive until it expires.
    """
    if user.deleted_at is not None:
        raise ApiError("account_deleted", 400)
    if replacing is not None:
        await db.execute(delete(AuthSession).where(AuthSession.token_hash == hash_token(replacing)))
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
    return NewSession(cookie=token, csrf_token=csrf_token)


def _ends_at(session: AuthSession) -> datetime:
    return min(session.expires_at, session.created_at + LONGEST_SIGN_IN)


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
    if _ends_at(session) <= now or user.deleted_at is not None:
        return None
    return session, user


def slide(session: AuthSession, now: datetime) -> bool:
    """Extend a session that has been idle for over an hour. True if it was extended, up to
    `LONGEST_SIGN_IN`."""
    if now - session.last_seen_at <= SLIDE_AFTER:
        return False
    session.last_seen_at = now
    session.expires_at = now + SESSION_LIFETIME
    session.expires_at = _ends_at(session)
    return True


def mark_for_renewal(request: Request, token: str, lifetime: timedelta) -> None:
    """Ask `install_cookie_renewal` to send the cookie again with this answer (see there)."""
    request.state.renew_session_cookie = (token, lifetime)


def install_cookie_renewal(app: FastAPI) -> None:
    """Send the renewed cookie when `current_user` slid the session.

    The browser expires the cookie on its own clock, so it must be renewed with the session.
    Setting it on the route's injected `Response` is not enough: routes that return their own
    `Response` (downloads, 204s) drop it. A middleware sees every answer. An answer that already
    sets the cookie (sign-in, sign-out) is left alone, so a sign-out is never undone.
    """

    @app.middleware("http")
    async def renew_session_cookie(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        renewal = getattr(request.state, "renew_session_cookie", None)
        sets_cookie = any(
            header.startswith(f"{COOKIE_NAME}=")
            for header in response.headers.getlist("set-cookie")
        )
        if renewal is not None and not sets_cookie:
            set_session_cookie(response, *renewal)
        return response


def set_session_cookie(
    response: Response, token: str, lifetime: timedelta = SESSION_LIFETIME
) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=int(lifetime.total_seconds()),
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


async def end_other_sessions(db: AsyncSession, token: str, user_id: UUID, now: datetime) -> int:
    """End every sign-in of this person but the one of this cookie value, and audit it. Returns
    how many could still be used. Connected agents are no sign-ins: each has its own Disconnect."""
    others = delete(AuthSession).where(
        AuthSession.user_id == user_id, AuthSession.token_hash != hash_token(token)
    )
    ended = (await db.scalars(others.returning(AuthSession))).all()
    await record(db, AuditAction.other_devices_signed_out, actor=user_id)
    return sum(_ends_at(session) > now for session in ended)


async def prune_expired(db: AsyncSession, now: datetime) -> None:
    """Delete sessions and emailed sign-in links that are past their expiry (they can never be
    used again, so keeping them only grows the tables)."""
    too_old = AuthSession.created_at <= now - LONGEST_SIGN_IN
    await db.execute(delete(AuthSession).where(or_(AuthSession.expires_at <= now, too_old)))
    await db.execute(delete(LoginToken).where(LoginToken.expires_at <= now))
