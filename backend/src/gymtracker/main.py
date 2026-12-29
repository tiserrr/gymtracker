"""Application factory. All routers mount under `/api/v1`."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, nullcontext, suppress
from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI, Request, Response
from httpx2 import AsyncBaseTransport
from starlette.middleware.sessions import SessionMiddleware

from gymtracker.about import routes as about_routes
from gymtracker.agents import routes as agent_routes
from gymtracker.auth.csrf import install_csrf
from gymtracker.auth.google import STATE_COOKIE, STATE_MAX_AGE_S, build_oauth
from gymtracker.auth.routes import router as auth_router
from gymtracker.auth.sessions import install_cookie_renewal
from gymtracker.body_limit import BodySizeLimit
from gymtracker.clock import Clock, utc_now
from gymtracker.config import Settings, get_settings
from gymtracker.db.engine import dispose_engine, init_engine
from gymtracker.demo import routes as demo_routes
from gymtracker.demo.service import MAINTENANCE_INTERVAL_S, maintenance_loop
from gymtracker.email.sender import get_email_sender
from gymtracker.errors import MCP_PATH, UnexpectedErrors, install_error_handlers
from gymtracker.exercises import routes as exercise_routes
from gymtracker.mcp_server.server import McpEndpoint, mcp_routes
from gymtracker.oauth import routes as oauth_routes
from gymtracker.oauth.cimd import ClientDocuments, ResolveHost
from gymtracker.oauth.library_log import quiet_library_logs
from gymtracker.plans import routes as plan_routes
from gymtracker.progress import routes as progress_routes
from gymtracker.ratelimit import FIFTEEN_MINUTES, ONE_HOUR, RateLimiter, RateLimits
from gymtracker.request_log import keep_queries_out_of_the_request_log
from gymtracker.users import consent, delete, export, settings_routes
from gymtracker.workouts import routes as workout_routes

API_PREFIX = "/api/v1"


def create_app(
    settings: Settings | None = None,
    *,
    now: Clock = utc_now,
    google_transport: AsyncBaseTransport | None = None,
    document_transport: AsyncBaseTransport | None = None,
    resolve_document_host: ResolveHost | None = None,
    maintenance_interval_s: float | None = MAINTENANCE_INTERVAL_S,
) -> FastAPI:
    """Build the app. Tests pass a settable clock `now` and a fake Google as `google_transport`.
    `document_transport` and `resolve_document_host` replace the network that agents' documents
    are fetched over.

    `maintenance_interval_s` is how often the background housekeeping (rate limits, expired
    demos, sessions and sign-in links) runs; None turns it off, which most tests want.
    """
    settings = settings or get_settings()
    keep_queries_out_of_the_request_log()
    mcp_endpoint = McpEndpoint(settings) if settings.agents_enabled else None

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        init_engine(settings.database_url)
        maintenance = None
        if maintenance_interval_s is not None:
            # The first round runs at startup, then one every interval.
            maintenance = asyncio.create_task(
                maintenance_loop(maintenance_interval_s, now, app.state.rate_limits)
            )
            app.state.maintenance_task = maintenance
        try:
            async with mcp_endpoint.running() if mcp_endpoint else nullcontext():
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
    app.state.rate_limits = RateLimits(
        email_start_per_ip=RateLimiter(settings.email_per_ip_limit, FIFTEEN_MINUTES),
        email_verify_per_ip=RateLimiter(settings.email_per_ip_limit, FIFTEEN_MINUTES),
        demo_per_ip=RateLimiter(settings.demo_per_ip_limit, ONE_HOUR),
        register_client_per_ip=RateLimiter(settings.register_agent_per_ip_limit, ONE_HOUR),
    )
    app.state.oauth = build_oauth(settings, google_transport)
    install_error_handlers(app)
    # Middleware added later runs first. The no-store header is put on every answer, including
    # the CSRF and body-size refusals, and an oversized body is refused before the CSRF check
    # asks the database about its session.
    install_cookie_renewal(app)
    install_csrf(app)
    app.add_middleware(BodySizeLimit)
    _install_no_store(app)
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
    app.add_middleware(UnexpectedErrors)  # last, so nothing can fail outside it

    api = APIRouter(prefix=API_PREFIX)

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    api.include_router(auth_router)
    api.include_router(demo_routes.router)
    for users_router in (settings_routes.router, consent.router, export.router, delete.router):
        api.include_router(users_router)
    api.include_router(about_routes.router)
    api.include_router(exercise_routes.router)
    api.include_router(plan_routes.router)
    api.include_router(progress_routes.router)
    api.include_router(workout_routes.router)
    if mcp_endpoint is not None:  # otherwise these addresses are not there at all
        quiet_library_logs()
        app.state.client_documents = ClientDocuments(
            app.state.rate_limits,
            own_host=urlsplit(settings.public_url).hostname,
            transport=document_transport,
            resolve_host=resolve_document_host,
        )
        api.include_router(agent_routes.router)
        api.include_router(oauth_routes.router)
        app.include_router(oauth_routes.well_known_router)
        app.router.routes.extend(mcp_routes(settings, mcp_endpoint))
    app.include_router(api)
    return app


def _install_no_store(app: FastAPI) -> None:
    """Every answer, to the app or an agent, is personal or short-lived: no browser or proxy may
    keep a copy."""

    @app.middleware("http")
    async def no_store(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        path = request.url.path
        if path.startswith(f"{API_PREFIX}/") or path == MCP_PATH:
            response.headers["Cache-Control"] = "no-store"
        return response
