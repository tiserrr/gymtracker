"""Sign-in routes: `/api/v1/auth/...`."""

import logging
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth import magic_link, sessions
from gymtracker.auth.deps import (
    CurrentUser,
    CurrentUserDep,
    DbDep,
    LimitsDep,
    NowDep,
    SenderDep,
    SessionUserDep,
    SettingsDep,
)
from gymtracker.auth.google import (
    GoogleSignInError,
    google_client,
    read_profile,
    redirect_to_google,
)
from gymtracker.auth.identities import IdentityConflict
from gymtracker.clientip import client_ip
from gymtracker.db.engine import system_db, user_db
from gymtracker.email.templates import sign_in_email
from gymtracker.errors import ApiError, log_refusal
from gymtracker.ratelimit import enforce
from gymtracker.users.models import User, UserSettings
from gymtracker.users.service import find_or_create_user

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])

# One "@" with something on both sides and a dot in the domain, and none of whitespace or
# `,<>"()`, which could turn one address into several or into a display name. Real validation
# is the email itself arriving; this only rejects typos and header tricks before we send.
Email = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        to_lower=True,
        max_length=254,
        pattern=r"""^[^@\s,<>"()]+@[^@\s,<>"()]+\.[^@\s,<>"()]+$""",
    ),
]


class StartRequest(BaseModel):
    email: Email
    # The person came from an agent that waits in this browser (the Connect page).
    connecting_agent: bool = False


class VerifyRequest(BaseModel):
    token: Annotated[str, StringConstraints(min_length=1, max_length=200)]


class SettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    units: str
    timezone: str
    locale: str
    increments: dict[str, Any]
    default_seconds_per_rep: float
    default_setup_s: int


class Me(BaseModel):
    id: UUID
    email: str
    is_demo: bool
    needs_terms: bool
    health_consent: bool
    csrf_token: str
    settings: SettingsOut


class SignedIn(Me):
    """What spending a link answers. `connecting_agent`: the link was asked for on the way to
    connecting an agent, which waits in the browser that asked."""

    connecting_agent: bool


async def build_me(db: AsyncSession, current: CurrentUser) -> Me:
    """`db` must act as `current` (from `user_db`) so row-level security shows their settings."""
    user = await db.get_one(User, current.id)
    settings = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    return Me(
        id=user.id,
        email=user.email,
        is_demo=user.is_demo,
        needs_terms=user.terms_accepted_at is None,
        health_consent=user.health_consent_at is not None,
        csrf_token=current.csrf_token,
        settings=SettingsOut.model_validate(settings),
    )


@router.post("/email/start", status_code=202, response_class=Response)
async def start(
    body: StartRequest,
    request: Request,
    settings: SettingsDep,
    at: NowDep,
    limits: LimitsDep,
    sender: SenderDep,
) -> Response:
    """Email a sign-in link. Always 202, whether or not the address has an account."""
    enforce(
        (limits.email_start_per_ip, client_ip(request)),
        (limits.email_start_per_email, body.email),
    )
    async with system_db() as session:
        token = await magic_link.issue_link(
            session,
            body.email,
            at,
            connecting_agent=body.connecting_agent and settings.agents_enabled,
        )
    link = magic_link.verify_url(settings.public_url, token)
    subject, text, html = sign_in_email(link)
    try:
        await sender.send(body.email, subject, text, html)
    except Exception as error:
        # Same 202 as success, so a mail outage does not reveal which addresses exist.
        # Log the error type only: messages from mail servers can echo the address.
        logger.error("Sending the sign-in email failed: %s", type(error).__name__)
    return Response(status_code=202)


@router.post("/email/verify")
async def verify(
    body: VerifyRequest,
    request: Request,
    response: Response,
    at: NowDep,
    limits: LimitsDep,
) -> SignedIn:
    """Spend a link: create the user if new, start a session, set the cookie."""
    enforce((limits.email_verify_per_ip, client_ip(request)))
    async with system_db() as session:
        link = await magic_link.spend_link(session, body.token, at)
        email = link.email
        user = await find_or_create_user(session, email=email, provider="email", subject=email)
        started = await sessions.create_session(
            session,
            user,
            provider="email",
            now=at,
            user_agent=request.headers.get("user-agent"),
            replacing=request.cookies.get(sessions.COOKIE_NAME),
        )
        current = CurrentUser(
            id=user.id, email=user.email, is_demo=user.is_demo, csrf_token=started.csrf_token
        )
    sessions.set_session_cookie(response, started.cookie)
    async with user_db(current.id) as session:
        me = await build_me(session, current)
    return SignedIn(**me.model_dump(), connecting_agent=link.connecting_agent)


class Providers(BaseModel):
    """What is switched on, for the pages that work signed out: the ways in that sign-in offers,
    and whether there is a Connect page for agents."""

    google: bool
    demo: bool
    agents: bool


@router.get("/providers")
async def providers(request: Request, settings: SettingsDep) -> Providers:
    return Providers(
        google=google_client(request) is not None,
        demo=settings.demo_enabled,
        agents=settings.agents_enabled,
    )


def _sign_in_failed(request: Request, code: str, reason: str | None = None) -> RedirectResponse:
    """Back to the sign-in page with `code`. The log gets `reason` where the page is told less."""
    log_refusal(request, reason or code)
    return RedirectResponse(f"/sign-in?error={code}", status_code=302)


@router.get("/google/start")
async def google_start(request: Request, settings: SettingsDep, limits: LimitsDep) -> Response:
    """Send the browser to Google. `state` and `nonce` go into the signed `gt_oauth` cookie.

    Both Google routes are browser navigations, so a refusal is a redirect to the sign-in page
    with a code, never a JSON error page.
    """
    client = google_client(request)
    if client is None:
        raise ApiError("google_not_configured", 404)
    if not limits.google_per_ip.hit(client_ip(request)):
        return _sign_in_failed(request, "rate_limited")
    try:
        return await redirect_to_google(client, request, settings)
    except GoogleSignInError as error:
        return _sign_in_failed(request, error.code)


@router.get("/google/callback")
async def google_callback(request: Request, at: NowDep, limits: LimitsDep) -> Response:
    """Google sends the browser back here. Failures redirect to the sign-in page with a code."""
    client = google_client(request)
    if client is None:
        raise ApiError("google_not_configured", 404)
    if not limits.google_per_ip.hit(client_ip(request)):
        return _sign_in_failed(request, "rate_limited")
    try:
        profile = await read_profile(client, request)
        async with system_db() as session:
            user = await find_or_create_user(
                session, email=profile.email, provider="google", subject=profile.subject
            )
            started = await sessions.create_session(
                session,
                user,
                provider="google",
                now=at,
                user_agent=request.headers.get("user-agent"),
                replacing=request.cookies.get(sessions.COOKIE_NAME),
            )
    except GoogleSignInError as error:
        return _sign_in_failed(request, error.code)
    except IdentityConflict as error:
        return _sign_in_failed(request, "sign_in_failed", error.code)
    except ApiError as error:
        if error.code != "account_deleted":
            raise
        return _sign_in_failed(request, "sign_in_failed", error.code)
    response = RedirectResponse("/", status_code=302)
    sessions.set_session_cookie(response, started.cookie)
    return response


@router.get("/me")
async def me(current: CurrentUserDep, session: DbDep) -> Me:
    return await build_me(session, current)


@router.post("/logout", status_code=204, response_class=Response)
async def logout(request: Request, current: SessionUserDep) -> Response:
    token = request.cookies[sessions.COOKIE_NAME]  # session_user already required it
    async with system_db() as session:
        await sessions.end_session(session, token, current.id)
    response = Response(status_code=204)
    sessions.clear_session_cookie(response)
    return response


class OthersSignedOut(BaseModel):
    ended: int  # sign-ins on other devices and in other browsers


@router.post("/logout-others")
async def logout_others(request: Request, current: CurrentUserDep, at: NowDep) -> OthersSignedOut:
    """Sign out everywhere else and stay signed in here. Connected agents stay connected."""
    token = request.cookies[sessions.COOKIE_NAME]  # current_user already required it
    async with system_db() as session:
        return OthersSignedOut(
            ended=await sessions.end_other_sessions(session, token, current.id, at)
        )
