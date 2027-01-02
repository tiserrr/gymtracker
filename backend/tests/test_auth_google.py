"""Google sign-in, against a fake Google (see `FakeGoogle`)."""

import hashlib
import logging
import time
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx2
import pytest
from fastapi import FastAPI
from itsdangerous import TimestampSigner
from joserfc import jwt
from joserfc.jwk import KeySet, RSAKey
from pydantic import SecretStr
from sqlalchemy import func, select

from conftest import FakeClock, MakeUser, SignIn, refusals
from gymtracker.audit.models import AuditLog
from gymtracker.auth import routes as auth_routes
from gymtracker.auth.identities import IdentityConflict
from gymtracker.auth.models import AuthIdentity
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.errors import ApiError
from gymtracker.main import create_app
from gymtracker.ratelimit import GOOGLE_LIMIT
from gymtracker.users.models import User

START = "/api/v1/auth/google/start"
CALLBACK = "/api/v1/auth/google/callback"
CLIENT_ID = "test-client-id.apps.example.org"
ISSUER = "https://accounts.google.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
KEY = RSAKey.generate_key(2048, parameters={"kid": "test-key"})


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(
        update={
            "google_client_id": SecretStr(CLIENT_ID),
            "google_client_secret": SecretStr("test-client-secret"),
        }
    )


class FakeGoogle:
    """Google's discovery, key and token endpoints, served to Authlib through its transport.

    Authlib 1.9 talks through `httpx2`, which `respx` cannot intercept, so the app takes a
    transport for its calls to Google. Nothing of ours is faked: Authlib still verifies the ID
    token's signature, issuer, audience, expiry and nonce, and our callback rules run for real.
    A request to any other URL fails the test.
    """

    def __init__(self) -> None:
        self.token_response: dict[str, Any] = {}
        # Set to answer the token request with this text instead of JSON.
        self.token_text: str | None = None
        self.down = False  # when True, every request fails as if Google were unreachable
        self.requests: list[httpx2.Request] = []
        self.transport = httpx2.MockTransport(self._handle)

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if self.down:
            raise httpx2.ConnectError("Google is unreachable", request=request)
        url = str(request.url)
        if url == f"{ISSUER}/.well-known/openid-configuration":
            return httpx2.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/o/oauth2/v2/auth",
                    "token_endpoint": TOKEN_URL,
                    "jwks_uri": JWKS_URL,
                },
            )
        if url == JWKS_URL:
            return httpx2.Response(200, json=KeySet([KEY]).as_dict(private=False))
        if url == TOKEN_URL and request.method == "POST":
            if self.token_text is not None:
                return httpx2.Response(200, text=self.token_text)
            return httpx2.Response(200, json=self.token_response)
        raise AssertionError(f"unexpected request to Google: {request.method} {url}")


@pytest.fixture
def google() -> FakeGoogle:
    return FakeGoogle()


@pytest.fixture
def app(settings: Settings, clock: FakeClock, google: FakeGoogle) -> FastAPI:
    return create_app(settings, now=clock, google_transport=google.transport)


def id_token(nonce: str, **overrides: Any) -> str:
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": CLIENT_ID,
        "sub": "google-sub-1",
        "email": "ada@example.org",
        "email_verified": True,
        "nonce": nonce,
        "iat": now,
        "exp": now + 3600,
    } | overrides
    return jwt.encode({"alg": "RS256", "kid": "test-key"}, claims, KEY)


async def begin(api: httpx2.AsyncClient) -> dict[str, str]:
    """Press "Sign in with Google": returns the `state` and `nonce` sent to Google."""
    started = await api.get(START)
    assert started.status_code == 302
    location = urlparse(started.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == (f"{ISSUER}/o/oauth2/v2/auth")
    query = {key: values[0] for key, values in parse_qs(location.query).items()}
    assert query["client_id"] == CLIENT_ID
    assert query["scope"] == "openid email"  # least scope: the name and picture are not used
    assert query["redirect_uri"] == "https://testserver/api/v1/auth/google/callback"
    return query


async def finish(
    api: httpx2.AsyncClient, google: FakeGoogle, flow: dict[str, str], **claims: Any
) -> httpx2.Response:
    """Google redirects back with a code; the token endpoint answers with a signed ID token."""
    google.token_response = {
        "access_token": "access",
        "token_type": "Bearer",
        "expires_in": 3600,
        "id_token": id_token(flow["nonce"], **claims),
    }
    return await api.get(CALLBACK, params={"code": "auth-code", "state": flow["state"]})


async def test_google_new_user_created(api: httpx2.AsyncClient, google: FakeGoogle) -> None:
    flow = await begin(api)

    done = await finish(api, google, flow)

    assert done.status_code == 302
    assert done.headers["location"] == "/"
    assert any(c.startswith("gt_session=") for c in done.headers.get_list("set-cookie"))
    me = (await api.get("/api/v1/auth/me")).json()
    assert me["email"] == "ada@example.org"
    assert me["settings"]["units"] == "kg"
    async with system_db() as db:
        identity = (await db.scalars(select(AuthIdentity))).one()
        audit = (await db.scalars(select(AuditLog).where(AuditLog.action == "sign_in"))).one()
    assert (identity.provider, identity.subject) == ("google", "google-sub-1")
    assert audit.meta == {"provider": "google"}


async def test_google_links_existing_email_user(
    api: httpx2.AsyncClient, google: FakeGoogle, sign_in: SignIn
) -> None:
    by_email = await sign_in(api, "ada@example.org")
    api.cookies.clear()
    flow = await begin(api)

    done = await finish(api, google, flow)

    assert done.headers["location"] == "/"
    assert (await api.get("/api/v1/auth/me")).json()["id"] == by_email["id"]
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 1
        providers = set((await db.scalars(select(AuthIdentity.provider))).all())
    assert providers == {"email", "google"}


async def test_google_known_identity_wins_over_a_changed_email(
    api: httpx2.AsyncClient, google: FakeGoogle
) -> None:
    await finish(api, google, await begin(api))
    api.cookies.clear()

    done = await finish(api, google, await begin(api), email="ada.new@example.org")

    assert done.headers["location"] == "/"
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 1
    assert (await api.get("/api/v1/auth/me")).json()["email"] == "ada@example.org"


async def test_google_unverified_email_rejected(
    api: httpx2.AsyncClient,
    google: FakeGoogle,
    make_user: MakeUser,
    caplog: pytest.LogCaptureFixture,
) -> None:
    victim = await make_user("ada@example.org")
    flow = await begin(api)

    done = await finish(api, google, flow, email_verified=False)

    assert done.headers["location"] == "/sign-in?error=google_email_unverified"
    assert not any(c.startswith("gt_session=") for c in done.headers.get_list("set-cookie"))
    assert (await api.get("/api/v1/auth/me")).status_code == 401
    async with system_db() as db:
        # No link was added to the existing account.
        assert await db.scalar(select(func.count()).select_from(AuthIdentity)) == 0
        assert (await db.scalars(select(User.id))).one() == victim.id
    assert refusals(caplog) == ["Refused: google_email_unverified at /api/v1/auth/google/callback"]


async def test_google_state_mismatch_rejected(api: httpx2.AsyncClient, google: FakeGoogle) -> None:
    flow = await begin(api)

    done = await finish(api, google, flow | {"state": "forged-state"})

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"
    assert (await api.get("/api/v1/auth/me")).status_code == 401


async def test_google_callback_without_start_rejected(
    api: httpx2.AsyncClient, google: FakeGoogle
) -> None:
    done = await finish(api, google, {"state": "x", "nonce": "y"})

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"


async def test_google_wrong_nonce_rejected(api: httpx2.AsyncClient, google: FakeGoogle) -> None:
    flow = await begin(api)

    done = await finish(api, google, flow | {"nonce": "replayed-from-elsewhere"})

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"


async def test_google_wrong_audience_rejected(api: httpx2.AsyncClient, google: FakeGoogle) -> None:
    done = await finish(api, google, await begin(api), aud="someone-elses-client")

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"


async def test_google_user_cancelling_is_a_failed_sign_in(
    api: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    flow = await begin(api)

    done = await api.get(CALLBACK, params={"error": "access_denied", "state": flow["state"]})

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"
    assert refusals(caplog) == ["Refused: sign_in_failed at /api/v1/auth/google/callback"]


async def test_google_deleted_account_rejected(
    api: httpx2.AsyncClient, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    await finish(api, google, await begin(api))
    api.cookies.clear()
    async with system_db() as db:
        (await db.scalars(select(User))).one().deleted_at = datetime(2026, 12, 1, tzinfo=UTC)

    done = await finish(api, google, await begin(api))

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"
    assert (await api.get("/api/v1/auth/me")).status_code == 401
    assert refusals(caplog) == ["Refused: account_deleted at /api/v1/auth/google/callback"]


async def test_google_state_cookie_is_signed_short_lived_and_scoped(
    api: httpx2.AsyncClient,
) -> None:
    started = await api.get(START)

    cookie = started.headers["set-cookie"]
    assert cookie.startswith("gt_oauth=")
    parts = {part.strip().lower() for part in cookie.split(";")}
    assert {
        "max-age=600",
        "path=/api/v1/auth/google",
        "secure",
        "httponly",
        "samesite=lax",
    } <= parts


async def test_google_state_cookie_is_signed_with_sha_256(
    api: httpx2.AsyncClient, google: FakeGoogle, settings: Settings
) -> None:
    flow = await begin(api)
    key = settings.secret_key.get_secret_value()
    signed = api.cookies["gt_oauth"]

    content = TimestampSigner(key, digest_method=hashlib.sha256).unsign(signed)

    # The same content signed the old way, with SHA-1, is a cookie we did not sign.
    api.cookies.clear()
    api.cookies.set("gt_oauth", TimestampSigner(key).sign(content).decode(), domain="testserver")
    done = await finish(api, google, flow)
    assert done.headers["location"] == "/sign-in?error=sign_in_failed"


async def test_google_disabled_without_client_id(settings: Settings) -> None:
    unconfigured = settings.model_copy(update={"google_client_id": None})
    transport = httpx2.ASGITransport(app=create_app(unconfigured))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        start = await http.get(START)
        callback = await http.get(CALLBACK, params={"code": "x", "state": "y"})

    for response in (start, callback):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "google_not_configured"


async def test_providers_reports_google_when_configured(api: httpx2.AsyncClient) -> None:
    response = await api.get("/api/v1/auth/providers")

    assert response.status_code == 200
    assert response.json() == {"google": True, "demo": True, "agents": False}


async def test_providers_reports_what_is_switched_off(settings: Settings) -> None:
    """The sign-in page hides the Google and demo buttons instead of offering a dead end."""
    off = settings.model_copy(update={"google_client_id": None, "demo_enabled": False})
    transport = httpx2.ASGITransport(app=create_app(off, maintenance_interval_s=None))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        response = await http.get("/api/v1/auth/providers")

    assert response.json() == {"google": False, "demo": False, "agents": False}


async def test_providers_says_when_agents_can_connect(settings: Settings) -> None:
    """Without it the Connect page is not there, like any address nobody made."""
    on = settings.model_copy(update={"agents_enabled": True})
    transport = httpx2.ASGITransport(app=create_app(on, maintenance_interval_s=None))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        response = await http.get("/api/v1/auth/providers")

    assert response.json()["agents"] is True


async def test_google_unreachable_at_start_is_a_failed_sign_in(
    api: httpx2.AsyncClient, google: FakeGoogle
) -> None:
    google.down = True  # discovery cannot be fetched

    started = await api.get(START)

    assert started.status_code == 302
    assert started.headers["location"] == "/sign-in?error=sign_in_failed"


@pytest.mark.parametrize(
    "malformed",
    [
        pytest.param({"token_text": "<html>Bad gateway</html>"}, id="not-json"),
        pytest.param(
            {"token_response": {"access_token": "a", "token_type": "Bearer", "expires_in": "soon"}},
            id="bad-expiry",
        ),
    ],
)
async def test_google_malformed_token_response_is_a_failed_sign_in(
    api: httpx2.AsyncClient, google: FakeGoogle, malformed: dict[str, Any]
) -> None:
    flow = await begin(api)
    for name, value in malformed.items():
        setattr(google, name, value)

    done = await api.get(CALLBACK, params={"code": "auth-code", "state": flow["state"]})

    assert done.status_code == 302
    assert done.headers["location"] == "/sign-in?error=sign_in_failed"


async def test_google_callback_passes_other_api_errors_through(
    api: httpx2.AsyncClient, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only the expected refusals become `sign_in_failed`; anything else is not hidden."""

    async def unexpected(*_: Any, **__: Any) -> User:
        raise ApiError("something_else", 409)

    monkeypatch.setattr(auth_routes, "find_or_create_user", unexpected)

    done = await finish(api, google, await begin(api))

    assert done.status_code == 409
    assert done.json()["error"]["code"] == "something_else"


async def test_google_identity_conflict_is_a_failed_sign_in(
    api: httpx2.AsyncClient,
    google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def conflict(*_: Any, **__: Any) -> User:
        raise IdentityConflict

    monkeypatch.setattr(auth_routes, "find_or_create_user", conflict)

    done = await finish(api, google, await begin(api))

    assert done.headers["location"] == "/sign-in?error=sign_in_failed"
    assert refusals(caplog) == ["Refused: identity_conflict at /api/v1/auth/google/callback"]


async def test_google_routes_are_rate_limited(
    api: httpx2.AsyncClient, google: FakeGoogle, caplog: pytest.LogCaptureFixture
) -> None:
    for _ in range(GOOGLE_LIMIT):
        assert (await api.get(START)).headers["location"].startswith(ISSUER)

    refused_start = await api.get(START)
    refused_callback = await api.get(CALLBACK, params={"code": "x", "state": "y"})

    for refused in (refused_start, refused_callback):
        assert refused.status_code == 302
        assert refused.headers["location"] == "/sign-in?error=rate_limited"
    assert refusals(caplog) == [
        "Refused: rate_limited at /api/v1/auth/google/start",
        "Refused: rate_limited at /api/v1/auth/google/callback",
    ]


@pytest.mark.parametrize("missing", ["google_client_id", "google_client_secret"])
def test_half_configured_google_warns_at_startup(
    settings: Settings, missing: str, caplog: pytest.LogCaptureFixture
) -> None:
    half = settings.model_copy(update={missing: None})

    with caplog.at_level(logging.WARNING):
        create_app(half, maintenance_interval_s=None)

    assert "Google sign-in is off" in caplog.text
    assert "test-client" not in caplog.text  # neither value is logged


def test_fully_configured_google_does_not_warn(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        create_app(settings, maintenance_interval_s=None)

    assert "Google sign-in" not in caplog.text
