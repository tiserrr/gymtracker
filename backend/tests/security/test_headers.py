"""Security headers.

The browser-facing headers are set by Caddy in front of the app, not by the API. They are
listed here once, as the expected values, and the deploy check (`deploy/smoke.sh --headers`,
run against the production Caddyfile in CI's `docker` job) asserts exactly these. What the
API itself sets is tested below.

The CSP has no `worker-src` or `manifest-src`: both fall back to `default-src 'self'`, which
is what the service worker and the web manifest need.
"""

import re

import httpx2
import pytest

from conftest import BACKEND_DIR, SignedInClient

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
# Every API answer is personal or short-lived, so no browser or proxy may keep a copy. The same for
# what agents get (`tests/mcp/test_server.py`).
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


DEPLOY = BACKEND_DIR.parent / "deploy"


def blocks(file: str, opening: str) -> list[tuple[str, str]]:
    """The blocks in a Caddyfile that begin with `opening`: their indentation and body."""
    text = (DEPLOY / file).read_text("utf-8")
    return re.findall(rf"^(\t*){re.escape(opening)} \{{\n(.*?)^\1\}}", text, re.M | re.S)


def test_the_web_server_passes_on_what_agents_call() -> None:
    """With the same headers, and to the API with the address the caller really has. The exact
    `/mcp` only: the API would redirect `/mcp/`, and an agent might take its token along."""
    text = (DEPLOY / "Caddyfile").read_text("utf-8")

    assert "@api path /api/* /mcp /.well-known/oauth-*\n" in text
    [(_, to_the_api)] = blocks("Caddyfile", "handle @api")
    assert "reverse_proxy gymtracker-api:8000 {" in to_the_api
    assert "header_up X-Real-IP {client_ip}" in to_the_api
    assert "header_up X-Forwarded-For {client_ip}" in to_the_api
    assert text.count("reverse_proxy") == 1


def test_plain_http_is_refused_for_agents_not_redirected() -> None:
    """Redirected, an agent would go on sending its token in the clear, and never learn of it."""
    text = (DEPLOY / "edge-site/gymtracker.caddy").read_text("utf-8")

    assert "@api path /api/* /mcp /mcp/* /.well-known/oauth-*\n" in text
    [(_, refused)] = blocks("edge-site/gymtracker.caddy", "handle @api")
    assert refused.strip() == 'respond "HTTPS required" 403'
