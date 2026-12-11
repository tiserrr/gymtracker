"""Security headers.

The browser-facing headers are set by Caddy in front of the app, not by the API. They are
listed here once, as the expected values, and the deploy check (`deploy/smoke.sh --headers`,
run against the production Caddyfile in CI's `docker` job) asserts exactly these. What the
API itself sets is tested below.

The CSP has no `worker-src` or `manifest-src`: both fall back to `default-src 'self'`, which
is what the service worker and the web manifest need.
"""

import httpx2
import pytest

from conftest import SignedInClient

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
    "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'"
)
SECURITY_HEADERS = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}
# Every API answer is personal or short-lived, so no browser or proxy may keep a copy.
API_CACHE_CONTROL = "no-store"


def test_expected_caddy_headers_are_the_agreed_set() -> None:
    """The values the deploy check compares against; a change here is a security decision."""
    assert set(SECURITY_HEADERS) == {
        "Content-Security-Policy",
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "Referrer-Policy",
        "Permissions-Policy",
    }
    directives = [part.strip() for part in CONTENT_SECURITY_POLICY.split(";")]
    assert "frame-ancestors 'none'" in directives
    assert not any("unsafe" in directive for directive in directives)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/v1/health"),  # public
        ("GET", "/api/v1/auth/me"),  # an error answer (401)
        ("GET", "/api/v1/plans/not-a-uuid"),  # a validation error answer
        ("GET", "/api/v1/no-such-route"),  # not found
        ("POST", "/api/v1/auth/email/start"),  # a 202 with its own Response
    ],
)
async def test_api_no_store_header(api: httpx2.AsyncClient, method: str, path: str) -> None:
    json = {"email": "ada@example.org"} if method == "POST" else None

    response = await api.request(method, path, json=json)

    assert response.headers["cache-control"] == API_CACHE_CONTROL


async def test_signed_in_answers_are_not_stored(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get("/api/v1/auth/me")

    assert response.status_code == 200
    assert response.headers["cache-control"] == API_CACHE_CONTROL
