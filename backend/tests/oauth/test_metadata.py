"""The document that tells an agent how to sign in here, and the switch over all of it."""

import httpx2
import pytest
from fastapi import FastAPI

from gymtracker.config import Settings
from gymtracker.main import create_app
from oauth_support import OAUTH, REGISTER

METADATA = "/.well-known/oauth-authorization-server"


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


async def test_the_exact_document(api: httpx2.AsyncClient) -> None:
    response = await api.get(METADATA)

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {
        "issuer": "https://testserver",  # no slash at the end: agents compare it as text
        "authorization_endpoint": "https://testserver/api/v1/oauth/authorize",
        "token_endpoint": "https://testserver/api/v1/oauth/token",
        "registration_endpoint": "https://testserver/api/v1/oauth/register",
        "revocation_endpoint": "https://testserver/api/v1/oauth/revoke",
        "scopes_supported": ["history:read", "plans:write", "workouts:write"],
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True,
    }


async def test_a_public_address_with_a_slash_gives_the_same_issuer(settings: Settings) -> None:
    app = create_app(settings.model_copy(update={"public_url": "https://testserver/"}))
    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url="https://testserver"
    ) as http:
        body = (await http.get(METADATA)).json()

    assert body["issuer"] == "https://testserver"
    assert body["token_endpoint"] == "https://testserver/api/v1/oauth/token"


class TestSwitchedOff:
    @pytest.fixture
    def settings(self, settings: Settings) -> Settings:
        return settings.model_copy(update={"agents_enabled": False})

    @pytest.mark.parametrize(
        ("method", "path"),
        [
            ("GET", METADATA),
            ("POST", REGISTER),
            ("GET", REGISTER),
            ("GET", f"{OAUTH}/authorize"),
            ("POST", f"{OAUTH}/token"),
            ("POST", f"{OAUTH}/revoke"),
            ("GET", f"{OAUTH}/requests/00000000-0000-0000-0000-000000000000"),
        ],
    )
    async def test_nothing_is_there(
        self, app: FastAPI, api: httpx2.AsyncClient, method: str, path: str
    ) -> None:
        response = await api.request(method, path, json={} if method == "POST" else None)
        nowhere = await api.get("/api/v1/no-such-address")

        assert response.status_code == nowhere.status_code == 404
        assert response.json() == nowhere.json()
        assert not [each for each in app.openapi()["paths"] if "oauth" in each]
