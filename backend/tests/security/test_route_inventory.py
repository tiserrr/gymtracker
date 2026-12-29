"""Every API route is either deliberately public or needs a signed-in user.

The inventory is read from the app itself, so a new route is checked the moment it is mounted:
a public route that is not listed in `PUBLIC_ROUTES` fails here, and every authenticated route
is called without a session and must answer 401. `test_cross_user.py` builds its cases from the
same inventory.
"""

from collections.abc import Iterator
from dataclasses import dataclass

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient
from pydantic import SecretStr

from conftest import TEST_APP_URL, TEST_OWNER_URL
from gymtracker.auth.deps import current_user, session_user
from gymtracker.config import Settings
from gymtracker.main import API_PREFIX, create_app

# Reachable without signing in, each for a reason: there is no session yet (sign-in, demo),
# or nothing private is answered (health, which sign-in methods exist).
PUBLIC_ROUTES = {
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/auth/providers"),
    ("POST", "/api/v1/auth/email/start"),
    ("POST", "/api/v1/auth/email/verify"),
    ("GET", "/api/v1/auth/google/start"),
    ("GET", "/api/v1/auth/google/callback"),
    ("POST", "/api/v1/demo"),
    # An agent introduces itself before anyone has connected it. It reads no session.
    ("POST", "/api/v1/oauth/register"),
    # The agent's side of signing in. The person's side, `/oauth/requests`, needs a session.
    ("GET", "/api/v1/oauth/authorize"),
    ("POST", "/api/v1/oauth/token"),
    ("POST", "/api/v1/oauth/revoke"),
}
# Outside `/api/v1` and switched off in production (`test_docs_disabled_in_prod`).
DOCS_ROUTES = {"/api/docs", "/api/openapi.json", "/docs/oauth2-redirect"}
# Public by nature: how to sign in here, the same for everyone.
WELL_KNOWN_ROUTES = {
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource/mcp",
}
# Needs an agent's token, never a session: `tests/mcp/`.
AGENT_ROUTES = {"/mcp"}


@dataclass(frozen=True)
class ApiRoute:
    method: str
    path: str  # with `{placeholders}`, as declared
    needs_sign_in: bool
    has_body: bool

    @property
    def path_params(self) -> list[str]:
        return [part[1:-1] for part in self.path.split("/") if part.startswith("{")]

    def __str__(self) -> str:
        return f"{self.method} {self.path}"


def _depends_on_a_session(dependant: Dependant) -> bool:
    return any(
        sub.call is session_user or _depends_on_a_session(sub) for sub in dependant.dependencies
    )


def all_paths(app: FastAPI) -> Iterator[str]:
    for context in iter_route_contexts(app.routes):
        if context.path_format is not None:
            yield context.path_format


def api_routes(app: FastAPI) -> list[ApiRoute]:
    """Every method and path under `/api/v1`, with whether it requires a session."""
    routes = []
    for context in iter_route_contexts(app.routes):
        path = context.path_format
        if path is None or not path.startswith(API_PREFIX):
            continue
        for method in sorted(context.methods or ()):
            routes.append(
                ApiRoute(
                    method=method,
                    path=path,
                    needs_sign_in=_depends_on_a_session(context.dependant),
                    has_body=context.body_field is not None,
                )
            )
    return routes


def _inventory_app() -> FastAPI:
    # Only the route table is read; nothing connects to the database.
    return create_app(
        Settings(
            environment="test",
            database_url=TEST_APP_URL,
            database_owner_url=TEST_OWNER_URL,
            public_url="https://testserver",
            secret_key=SecretStr("inventory"),
            agents_enabled=True,  # so the routes behind the switch are checked too
        ),
        maintenance_interval_s=None,
    )


ROUTES = api_routes(_inventory_app())
AUTHENTICATED = [route for route in ROUTES if route.needs_sign_in]


def test_inventory_sees_every_route_in_the_schema() -> None:
    """Guards the walk itself: if FastAPI changed how routes are nested, the inventory would
    silently shrink and every check built on it would pass for nothing."""
    schema = _inventory_app().openapi()
    in_schema = {
        (method.upper(), path)
        for path, operations in schema["paths"].items()
        if path not in WELL_KNOWN_ROUTES
        for method in operations
    }

    assert {(route.method, route.path) for route in ROUTES} == in_schema
    assert len(AUTHENTICATED) > 30


def test_every_route_is_public_by_choice_or_needs_sign_in() -> None:
    unlisted = [
        str(route)
        for route in ROUTES
        if not route.needs_sign_in and (route.method, route.path) not in PUBLIC_ROUTES
    ]

    assert unlisted == [], "public without being listed in PUBLIC_ROUTES"


def test_every_signed_in_route_but_signing_out_is_limited() -> None:
    """`session_user` alone would leave a route without the per-user limit."""

    def limited(dependant: Dependant) -> bool:
        return any(sub.call is current_user or limited(sub) for sub in dependant.dependencies)

    unlimited = {
        (method, context.path_format)
        for context in iter_route_contexts(_inventory_app().routes)
        if getattr(context, "dependant", None) and _depends_on_a_session(context.dependant)
        for method in context.methods or ()
        if not limited(context.dependant)
    }

    assert unlimited == {("POST", "/api/v1/auth/logout")}


def test_public_list_has_no_stale_or_protected_entries() -> None:
    """A listed route that was removed, or now needs a session, must leave the list too."""
    public = {(route.method, route.path) for route in ROUTES if not route.needs_sign_in}

    assert PUBLIC_ROUTES - public == set()


def test_nothing_is_mounted_outside_the_api_and_the_docs() -> None:
    paths = set(all_paths(_inventory_app()))
    outside = paths - DOCS_ROUTES - WELL_KNOWN_ROUTES - AGENT_ROUTES

    assert paths > WELL_KNOWN_ROUTES | AGENT_ROUTES
    assert all(path.startswith(f"{API_PREFIX}/") for path in outside), outside


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


def _fill(path: str) -> str:
    """A well-formed value for every path parameter, so only the missing session can fail."""
    values = {"slug": "barbell_squat"}
    for part in path.split("/"):
        if part.startswith("{"):
            name = part[1:-1]
            path = path.replace(part, values.get(name, "00000000-0000-0000-0000-000000000000"))
    return path


@pytest.mark.parametrize("route", AUTHENTICATED, ids=str)
async def test_authenticated_route_without_session_is_401(
    api: httpx2.AsyncClient, route: ApiRoute
) -> None:
    response = await api.request(
        route.method, _fill(route.path), json={} if route.has_body else None
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_signed_in"


@pytest.mark.parametrize("path", ["/api/docs", "/api/openapi.json"])
def test_docs_disabled_in_prod(settings: Settings, path: str) -> None:
    prod = create_app(settings.model_copy(update={"environment": "prod"}))
    test = create_app(settings)
    # Not entered as a context manager, so no lifespan: these requests never touch the database.
    base = "https://testserver"

    assert TestClient(prod, base_url=base).get(path).status_code == 404
    assert TestClient(test, base_url=base).get(path).status_code == 200
