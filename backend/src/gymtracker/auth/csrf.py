"""CSRF protection: every state-changing request must echo the session's CSRF token.

The cookie is sent automatically by the browser, even on a request a malicious page triggers.
The `X-CSRF-Token` header is not: only our own page can read the token (from `GET /auth/me`)
and add the header. `SameSite=Lax` already blocks most cross-site posts; this is the second wall.

The sign-in routes cannot ask for a token (there is no session yet). For them the browser's own
word decides: a post another site made is refused, so a hostile page cannot sign its visitor in
to an account of the attacker's choosing ("login CSRF").
"""

import secrets
from collections.abc import Awaitable, Callable
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response

from gymtracker.auth.sessions import COOKIE_NAME, find_live_session
from gymtracker.db.engine import system_db
from gymtracker.errors import error_response, log_refusal

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
PROTECTED_PREFIX = "/api/v1/"  # so not `/mcp`, which takes a token and never the cookie
# Reached before a session exists (or, for the demo, to create one), so there is no token yet.
EXEMPT_PREFIXES = ("/api/v1/auth/email/", "/api/v1/auth/google/")
EXEMPT_PATHS = ("/api/v1/demo",)  # exact: "/api/v1/demo-anything" is still protected
# Called by agents, which have no session; one on a desktop may send an origin of its own. These
# routes must never read the session cookie: then there is nothing to forge. Exact paths.
NO_SESSION_PATHS = ("/api/v1/oauth/register", "/api/v1/oauth/token", "/api/v1/oauth/revoke")
HEADER = "X-CSRF-Token"


def _is_write(request: Request) -> bool:
    return request.method not in SAFE_METHODS and request.url.path.startswith(PROTECTED_PREFIX)


def _is_exempt(request: Request) -> bool:
    path = request.url.path
    return path in EXEMPT_PATHS or path.startswith(EXEMPT_PREFIXES)


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def from_another_site(request: Request) -> bool:
    """Did a page of another site make this request?

    Browsers send `Sec-Fetch-Site`; only `same-origin` (our page) and `none` (typed or
    bookmarked) are ours. `same-site` is refused too: on a shared domain a sibling subdomain is
    a different app. Older browsers without it still send `Origin` on a cross-site post, which
    must then be our public address. A request with neither comes from no browser at all, and
    there is no visitor to attack.
    """
    site = request.headers.get("sec-fetch-site")
    if site is not None:
        return site not in ("same-origin", "none")
    origin = request.headers.get("origin")
    return origin is not None and origin != _origin(request.app.state.settings.public_url)


def _refuse(request: Request) -> Response:
    # Answered here, before any error handler could log it.
    log_refusal(request, "csrf_failed")
    return error_response("csrf_failed", 403, None)


async def _csrf_middleware(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    if not _is_write(request) or request.url.path in NO_SESSION_PATHS:
        return await call_next(request)
    if _is_exempt(request):
        if from_another_site(request):
            return _refuse(request)
        return await call_next(request)
    token = request.cookies.get(COOKIE_NAME)
    # With no session cookie (or one that matches no live session) there is no session to
    # forge a request for: the route itself answers 401.
    if token is not None:
        async with system_db() as db:
            found = await find_live_session(db, token, request.app.state.now())
        if found is not None:
            sent = request.headers.get(HEADER, "")
            if not secrets.compare_digest(sent.encode(), found[0].csrf_token.encode()):
                return _refuse(request)
    return await call_next(request)


def install_csrf(app: FastAPI) -> None:
    app.middleware("http")(_csrf_middleware)
