"""Application factory. All routers mount under `/api/v1`."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

from fastapi import APIRouter, FastAPI
from httpx2 import AsyncBaseTransport
from starlette.middleware.sessions import SessionMiddleware

from gymtracker.auth.csrf import install_csrf
from gymtracker.auth.google import STATE_COOKIE, STATE_MAX_AGE_S, build_oauth
from gymtracker.auth.routes import router as auth_router
from gymtracker.clock import Clock, utc_now
from gymtracker.config import Settings, get_settings
from gymtracker.db.engine import dispose_engine, init_engine
from gymtracker.demo import routes as demo_routes
from gymtracker.demo.service import MAINTENANCE_INTERVAL_S, maintenance_loop
from gymtracker.email.sender import get_email_sender
from gymtracker.errors import install_error_handlers
from gymtracker.exercises import routes as exercise_routes
from gymtracker.plans import routes as plan_routes
from gymtracker.progress import routes as progress_routes
from gymtracker.ratelimit import RateLimits
from gymtracker.users import consent, delete, export, settings_routes
from gymtracker.workouts import routes as workout_routes

API_PREFIX = "/api/v1"


def create_app(
    settings: Settings | None = None,
    *,
    now: Clock = utc_now,
    google_transport: AsyncBaseTransport | None = None,
    maintenance_interval_s: float | None = MAINTENANCE_INTERVAL_S,
) -> FastAPI:
    """Build the app. Tests pass a settable clock `now` and a fake Google as `google_transport`.

    `maintenance_interval_s` is how often the background housekeeping (expired demos, sessions
    and sign-in links) runs; None turns it off, which most tests want.
    """
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        init_engine(settings.database_url)
        maintenance = None
        if maintenance_interval_s is not None:
            # The first round runs at startup, then one every interval.
            maintenance = asyncio.create_task(maintenance_loop(maintenance_interval_s, now))
            app.state.maintenance_task = maintenance
        try:
            yield
        finally:
            if maintenance is not None:
                maintenance.cancel()
                with suppress(asyncio.CancelledError):
                    await maintenance
            await dispose_engine()

    app = FastAPI(
        lifespan=lifespan,
        title="GymTracker",
        # Interactive docs stay off in production (checked in the security task).
        docs_url=None if settings.environment == "prod" else "/api/docs",
        redoc_url=None,
        openapi_url=None if settings.environment == "prod" else "/api/openapi.json",
    )
    app.state.settings = settings
    app.state.now = now
    app.state.email_sender = get_email_sender(settings)
    # In-memory limits: one set per app, so this must stay a single-process deployment (ADR 0002).
    app.state.rate_limits = RateLimits()
    app.state.oauth = build_oauth(settings, google_transport)
    install_error_handlers(app)
    install_csrf(app)
    # Only Google sign-in uses a session, for its `state` and `nonce`: a signed cookie that
    # lives 10 minutes and is sent to the Google routes only.
    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.secret_key.get_secret_value(),
        session_cookie=STATE_COOKIE,
        max_age=STATE_MAX_AGE_S,
        path=f"{API_PREFIX}/auth/google",
        same_site="lax",
        https_only=True,
    )

    api = APIRouter(prefix=API_PREFIX)

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    api.include_router(auth_router)
    api.include_router(demo_routes.router)
    for users_router in (settings_routes.router, consent.router, export.router, delete.router):
        api.include_router(users_router)
    api.include_router(exercise_routes.router)
    api.include_router(plan_routes.router)
    api.include_router(progress_routes.router)
    api.include_router(workout_routes.router)
    app.include_router(api)
    return app
