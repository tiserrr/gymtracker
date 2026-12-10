"""Application factory. All routers mount under `/api/v1`."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI

from gymtracker.auth.csrf import install_csrf
from gymtracker.auth.routes import router as auth_router
from gymtracker.clock import Clock, utc_now
from gymtracker.config import Settings, get_settings
from gymtracker.db.engine import dispose_engine, init_engine
from gymtracker.email.sender import get_email_sender
from gymtracker.errors import install_error_handlers
from gymtracker.ratelimit import RateLimits

API_PREFIX = "/api/v1"


def create_app(settings: Settings | None = None, *, now: Clock = utc_now) -> FastAPI:
    """Build the app. `now` is the clock; tests pass a settable one."""
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        init_engine(settings.database_url)
        yield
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
    install_error_handlers(app)
    install_csrf(app)

    api = APIRouter(prefix=API_PREFIX)

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    api.include_router(auth_router)
    app.include_router(api)
    return app
