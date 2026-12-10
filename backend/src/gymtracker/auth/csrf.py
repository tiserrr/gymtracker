"""CSRF protection: every state-changing request must echo the session's CSRF token.

The cookie is sent automatically by the browser, even on a request a malicious page triggers.
The `X-CSRF-Token` header is not: only our own page can read the token (from `GET /auth/me`)
and add the header. `SameSite=Lax` already blocks most cross-site posts; this is the second wall.
"""

import secrets
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response

from gymtracker.auth.sessions import COOKIE_NAME, find_live_session
from gymtracker.db.engine import system_db
from gymtracker.errors import error_response

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
PROTECTED_PREFIX = "/api/v1/"
# Reached before a session exists (or, for the demo, to create one), so there is no token yet.
EXEMPT_PREFIXES = ("/api/v1/auth/email/", "/api/v1/auth/google/")
EXEMPT_PATHS = ("/api/v1/demo",)  # exact: "/api/v1/demo-anything" is still protected
HEADER = "X-CSRF-Token"


def _needs_check(request: Request) -> bool:
    path = request.url.path
    return (
        request.method not in SAFE_METHODS
        and path.startswith(PROTECTED_PREFIX)
        and path not in EXEMPT_PATHS
        and not path.startswith(EXEMPT_PREFIXES)
    )


async def _csrf_middleware(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    token = request.cookies.get(COOKIE_NAME)
    # With no session cookie (or one that matches no live session) there is no session to
    # forge a request for: the route itself answers 401.
    if token is not None and _needs_check(request):
        async with system_db() as db:
            found = await find_live_session(db, token, request.app.state.now())
        if found is not None:
            sent = request.headers.get(HEADER, "")
            if not secrets.compare_digest(sent.encode(), found[0].csrf_token.encode()):
                return error_response("csrf_failed", 403, None)
    return await call_next(request)


def install_csrf(app: FastAPI) -> None:
    app.middleware("http")(_csrf_middleware)
