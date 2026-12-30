"""FastAPI dependencies: who is calling, and a database transaction acting as them."""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.sessions import COOKIE_NAME, find_live_session, mark_for_renewal, slide
from gymtracker.config import Settings
from gymtracker.db.engine import system_db, user_db
from gymtracker.email.sender import EmailSender
from gymtracker.errors import ApiError
from gymtracker.ratelimit import RateLimits, enforce


def app_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def now(request: Request) -> datetime:
    current: datetime = request.app.state.now()
    return current


def email_sender(request: Request) -> EmailSender:
    sender: EmailSender = request.app.state.email_sender
    return sender


def rate_limits(request: Request) -> RateLimits:
    limits: RateLimits = request.app.state.rate_limits
    return limits


NowDep = Annotated[datetime, Depends(now)]
SettingsDep = Annotated[Settings, Depends(app_settings)]
SenderDep = Annotated[EmailSender, Depends(email_sender)]
LimitsDep = Annotated[RateLimits, Depends(rate_limits)]


@dataclass(frozen=True)
class CurrentUser:
    id: UUID
    email: str
    is_demo: bool
    csrf_token: str


async def session_user(request: Request, at: NowDep) -> CurrentUser:
    """The signed-in user, or 401 `not_signed_in`. Also keeps the session sliding.

    Use `current_user`, which has the limit too. Only signing out depends on this directly: it
    must never be refused, because the app forgets the user either way and the session would live
    on unseen.
    """
    token = request.cookies.get(COOKIE_NAME)
    if token is None:
        raise ApiError("not_signed_in", 401)
    async with system_db() as db:
        found = await find_live_session(db, token, at)
        if found is None:
            raise ApiError("not_signed_in", 401)
        session, user = found
        if slide(session, at):
            mark_for_renewal(request, token, session.expires_at - at)
        return CurrentUser(
            id=user.id, email=user.email, is_demo=user.is_demo, csrf_token=session.csrf_token
        )


SessionUserDep = Annotated[CurrentUser, Depends(session_user)]


async def current_user(user: SessionUserDep, limits: LimitsDep) -> CurrentUser:
    """The signed-in user, with the request counted against their own limit (429)."""
    enforce((limits.signed_in_per_user, str(user.id)))
    return user


CurrentUserDep = Annotated[CurrentUser, Depends(current_user)]


async def db(user: CurrentUserDep) -> AsyncIterator[AsyncSession]:
    """A transaction in which row-level security shows only the signed-in user's rows."""
    async with user_db(user.id) as session:
        yield session


# `scope="function"`: the transaction commits when the route returns, before the answer is sent.
# FastAPI's default ends it after the answer, so a client could read before the commit (the app
# imports a plan and activates it at once, and the activation found no plan).
DbDep = Annotated[AsyncSession, Depends(db, scope="function")]


async def forbid_demo(user: CurrentUserDep) -> None:
    """Dependency for routes a demo account may not use (export, withdrawing consent, agents,
    imports): 403 `not_in_demo`. Account deletion deliberately does not use it."""
    if user.is_demo:
        raise ApiError("not_in_demo", 403)
