"""`POST /api/v1/demo`: start a private demo account and sign in as it."""

from fastapi import APIRouter, Request, Response

from gymtracker.auth import sessions
from gymtracker.auth.deps import CurrentUser, LimitsDep, NowDep, SettingsDep
from gymtracker.auth.routes import Me, build_me
from gymtracker.clientip import client_ip
from gymtracker.db.engine import system_db, user_db
from gymtracker.demo.service import (
    discard_demo_user,
    live_demo_count,
    lock_demo_creation,
    reserve_demo_user,
    seed_demo_user,
)
from gymtracker.errors import ApiError
from gymtracker.ratelimit import enforce

router = APIRouter(prefix="/demo", tags=["demo"])


@router.post("")
async def start_demo(
    request: Request, response: Response, settings: SettingsDep, at: NowDep, limits: LimitsDep
) -> Me:
    """Give the visitor their own copy of the demo, expiring in 24 hours.

    No sign-in or CSRF token is needed: there is nothing to protect yet, and the limits are
    5 demos per hour per address and `demo_max_live` alive at once (503 `demo_busy`). The cap is
    strict: it is checked and the user inserted under a short database lock.
    """
    if not settings.demo_enabled:
        raise ApiError("demo_disabled", 404)
    # Short transaction: the cap is checked and the user inserted under a lock, so the cap is
    # strict, and the lock is released before the (slow) seeding starts.
    async with system_db() as db:
        await lock_demo_creation(db)
        # A full house is answered before the visitor's rate-limit token is spent.
        if await live_demo_count(db, at) >= settings.demo_max_live:
            raise ApiError("demo_busy", 503)
        enforce((limits.demo_per_ip, client_ip(request)))
        user = await reserve_demo_user(db, at)
    try:
        async with system_db() as db:
            await seed_demo_user(db, user, at)
            started = await sessions.create_session(
                db,
                user,
                provider="demo",
                now=at,
                user_agent=request.headers.get("user-agent"),
                replacing=request.cookies.get(sessions.COOKIE_NAME),
            )
    except Exception:
        # Expiry cleanup is the backstop if even this does not run (a crash between the two).
        await discard_demo_user(user)
        raise
    current = CurrentUser(id=user.id, email=user.email, is_demo=True, csrf_token=started.csrf_token)
    sessions.set_session_cookie(response, started.cookie)
    async with user_db(current.id) as session:
        return await build_me(session, current)
