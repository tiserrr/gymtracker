"""Emailed sign-in links: issue one, and later spend it exactly once."""

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.models import LoginToken
from gymtracker.auth.tokens import hash_token, new_token
from gymtracker.errors import ApiError

LINK_LIFETIME = timedelta(minutes=15)


def verify_url(public_url: str, token: str) -> str:
    """The link in the email. The token is in the fragment (`#`), which browsers never send to
    a server, so it cannot end up in access logs. The page reads it and POSTs it to verify."""
    return f"{public_url.rstrip('/')}/auth/verify#token={token}"


async def issue_link(
    db: AsyncSession, email: str, now: datetime, *, connecting_agent: bool = False
) -> str:
    """Store a new link for `email` and return its token (only the hash is stored)."""
    token, token_hash = new_token()
    db.add(
        LoginToken(
            token_hash=token_hash,
            email=email,
            created_at=now,
            expires_at=now + LINK_LIFETIME,
            connecting_agent=connecting_agent,
        )
    )
    return token


async def spend_link(db: AsyncSession, token: str, now: datetime) -> LoginToken:
    """Mark the link used and return it: whose it is, and what it was asked for.

    Raises `link_invalid` (we never issued it), `link_used` or `link_expired`, all 400. The row
    is locked while we look, so two requests spending the same link cannot both succeed.
    """
    row = await db.scalar(
        select(LoginToken).where(LoginToken.token_hash == hash_token(token)).with_for_update()
    )
    if row is None:
        raise ApiError("link_invalid", 400)
    if row.used_at is not None:
        raise ApiError("link_used", 400)
    if now > row.expires_at:
        raise ApiError("link_expired", 400)
    row.used_at = now
    return row
