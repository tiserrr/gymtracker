"""Agents that register themselves (DCR), the fallback for those without a document."""

import json
import logging
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from conftest import SignIn, refusals
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.oauth.models import OAuthClient
from gymtracker.oauth.provider import AgentOAuthProvider
from gymtracker.ratelimit import RateLimiter
from oauth_support import CALLBACK, REGISTER, RESOURCE


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


JSON = {"Content-Type": "application/json"}


def request(**changes: Any) -> dict[str, Any]:
    return {"client_name": "Example Agent", "redirect_uris": [CALLBACK]} | changes


async def stored() -> list[OAuthClient]:
    async with system_db() as db:
        return list(await db.scalars(select(OAuthClient)))


async def test_registering(app: FastAPI, api: httpx2.AsyncClient) -> None:
    response = await api.post(REGISTER, json=request(redirect_uris=[CALLBACK, "http://localhost"]))

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    [row] = await stored()
    assert (row.kind, row.client_id, row.name) == ("dcr", body["client_id"], "Example Agent")
    assert row.redirect_uris == [CALLBACK, "http://localhost/"]
    assert row.metadata_expires_at is None
    provider = AgentOAuthProvider(
        app.state.client_documents,
        app.state.rate_limits,
        app.state.now(),
        "x",
        resource=RESOURCE,
    )
    client = await provider.get_client(body["client_id"])
    assert client is not None
    assert client.client_name == "Example Agent"


@pytest.mark.parametrize("method", [None, "none", "client_secret_post", "client_secret_basic"])
async def test_every_client_is_public(api: httpx2.AsyncClient, method: str | None) -> None:
    """The library makes a secret unless the client asks for none. We would have to guard it."""
    response = await api.post(REGISTER, json=request(token_endpoint_auth_method=method))

    assert response.status_code == 201
    body = response.json()
    assert body["token_endpoint_auth_method"] == "none"
    assert not [key for key in body if "secret" in key]


async def test_the_answer_claims_only_what_is_kept(api: httpx2.AsyncClient) -> None:
    response = await api.post(
        REGISTER,
        json=request(
            scope="history:read offline_access",
            logo_uri="https://agent.example/logo.png",
            client_uri="https://agent.example/",
            contacts=["someone@example.org"],
            software_id="x",
            grant_types=["authorization_code"],
        ),
    )

    body = response.json()
    body.pop("client_id")
    body.pop("client_id_issued_at")
    assert body == {
        "client_name": "Example Agent",
        "redirect_uris": [CALLBACK],
        "scope": "history:read",
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "application_type": "native",
    }


async def test_registering_for_changes_alone_registers_for_reading_too(
    api: httpx2.AsyncClient,
) -> None:
    response = await api.post(REGISTER, json=request(scope="plans:write"))

    assert response.json()["scope"] == "history:read plans:write"


@pytest.mark.parametrize(
    "redirects",
    [
        ["https://*.example/callback"],
        ["https://agent.example/*"],
        ["http://agent.example/callback"],
        ["agent-app://callback"],
        [CALLBACK, "https://agent.example/x#y"],
        [f"{CALLBACK}/{n}" for n in range(11)],
    ],
)
async def test_the_redirect_rules_hold(api: httpx2.AsyncClient, redirects: list[str]) -> None:
    response = await api.post(REGISTER, json=request(redirect_uris=redirects))

    assert response.status_code == 400
    assert response.json()["error"] == "invalid_redirect_uri"
    assert await stored() == []


@pytest.mark.parametrize(
    "body", [b"", b"nonsense", b"{}", b'{"redirect_uris": ["*"]}', b'{"redirect_uris": []}']
)
async def test_nonsense_is_refused_in_oauths_own_shape(
    api: httpx2.AsyncClient, body: bytes
) -> None:
    response = await api.post(REGISTER, content=body, headers=JSON)

    assert response.status_code == 400
    assert response.json()["error"] == "invalid_client_metadata"
    assert await stored() == []


async def test_a_registration_may_not_be_bigger_than_a_document(api: httpx2.AsyncClient) -> None:
    response = await api.post(REGISTER, json=request(jwks="x" * 64 * 1024))

    assert response.status_code == 400
    assert response.json()["error"] == "invalid_client_metadata"


async def test_ten_an_hour_for_one_address(
    app: FastAPI, api: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    answers = [await api.post(REGISTER, json=request()) for _ in range(11)]

    assert [answer.status_code for answer in answers] == [201] * 10 + [429]
    last = answers[-1]
    assert last.json() == {"error": "temporarily_unavailable"}
    assert 0 < int(last.headers["retry-after"]) <= 60 * 60
    assert refusals(caplog) == [f"Refused: rate_limited at {REGISTER}"]


async def test_one_ipv6_network_is_one_caller(app: FastAPI) -> None:
    """A single household or server has 2^64 IPv6 addresses to send from."""
    app.state.rate_limits.register_client_per_ip = RateLimiter(1, 60)

    async def register_from(address: str) -> int:
        transport = httpx2.ASGITransport(app=app, client=(address, 50000))
        async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
            return (await http.post(REGISTER, json=request())).status_code

    assert await register_from("2001:db8:1:2::1") == 201
    assert await register_from("2001:db8:1:2:ffff::9") == 429
    assert await register_from("2001:db8:1:3::1") == 201
    # An IPv4 caller written as IPv6 is still one address, not all of IPv4.
    assert await register_from("::ffff:203.0.113.1") == 201
    assert await register_from("::ffff:203.0.113.2") == 201
    assert await register_from("203.0.113.1") == 429


async def test_registering_has_a_limit_over_all_addresses(
    app: FastAPI, api: httpx2.AsyncClient
) -> None:
    """The rows share a disk with everyone's workouts. Only what is stored counts, so nonsense
    from strangers does not use it up."""
    await api.post(REGISTER, content=b"nonsense", headers=JSON)
    await api.post(REGISTER, json=request(redirect_uris=["agent-app://x"]))
    limiter = app.state.rate_limits.register_client_total
    assert [limiter.hit("all") for _ in range(301)][-2:] == [True, False]

    refused = await api.post(REGISTER, json=request())
    assert refused.status_code == 429
    assert int(refused.headers["retry-after"]) > 0
    assert await stored() == []


async def test_a_web_page_cannot_make_its_visitors_register(api: httpx2.AsyncClient) -> None:
    """A page may send plain text to any site without asking, but not JSON."""
    for headers in ({"Content-Type": "text/plain"}, {}):
        response = await api.post(REGISTER, content=json.dumps(request()), headers=headers)
        assert response.status_code == 400
        assert response.json()["error"] == "invalid_client_metadata"
    charset = {"Content-Type": "application/json; charset=utf-8"}
    response = await api.post(REGISTER, content=json.dumps(request()), headers=charset)
    assert response.status_code == 201


async def test_registering_ignores_the_session(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    """An agent has no CSRF token, and one on a desktop may send an origin of its own. The route
    reads no cookie, so there is nothing to forge; every other write is still protected."""
    await sign_in(api, "ada@example.org")
    elsewhere = {"Origin": "https://agent.example", "Sec-Fetch-Site": "cross-site"}

    assert (await api.post(REGISTER, json=request(), headers=elsewhere)).status_code == 201
    for path in (f"{REGISTER}/", f"{REGISTER}-more", "/api/v1/oauth/other"):
        assert (await api.post(path, json={})).status_code == 403


async def test_errors_before_the_route_have_oauths_shape_too(api: httpx2.AsyncClient) -> None:
    too_big = await api.post(REGISTER, content=b"x" * (1024 * 1024 + 1))
    wrong_method = await api.get(REGISTER)

    assert (too_big.status_code, too_big.json()) == (413, {"error": "invalid_request"})
    assert (wrong_method.status_code, wrong_method.json()) == (405, {"error": "invalid_request"})


async def test_an_unexpected_error(
    api: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def broken(*_: object, **__: object) -> None:
        raise RuntimeError("row of ada@example.org")

    monkeypatch.setattr("gymtracker.oauth.provider.add_registered_client", broken)

    response = await api.post(REGISTER, json=request())

    assert response.status_code == 500
    assert response.json() == {"error": "server_error"}
    assert response.headers["cache-control"] == "no-store"
    assert f"Unexpected RuntimeError at {REGISTER}" in caplog.messages
    assert "ada@" not in caplog.text


async def test_nothing_about_the_client_is_logged(
    api: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    client_id = (await api.post(REGISTER, json=request())).json()["client_id"]
    await api.post(REGISTER, json=request(redirect_uris=["http://agent.example/x"]))

    ours = [r for r in caplog.records if r.name.startswith(("gymtracker", "mcp"))]
    text = "\n".join(record.getMessage() for record in ours)
    for private in (client_id, "agent.example", "Example Agent", "203.0.113.9"):
        assert private not in text
