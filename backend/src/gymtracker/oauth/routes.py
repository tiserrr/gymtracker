"""The addresses agents talk to. Mounted only while `agents_enabled` is on.

Thin routes of our own around the library's handlers. Its `create_auth_routes` would fix the
addresses and offer client secrets.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from mcp.server.auth.handlers.metadata import MetadataHandler
from mcp.server.auth.handlers.register import RegistrationErrorResponse, RegistrationHandler
from mcp.server.auth.json_response import PydanticJSONResponse
from mcp.server.auth.settings import ClientRegistrationOptions

from gymtracker.auth.deps import LimitsDep, NowDep, SettingsDep
from gymtracker.clientip import client_network
from gymtracker.oauth.cimd import MAX_DOCUMENT_BYTES
from gymtracker.oauth.metadata import METADATA_PATH, authorization_server_metadata
from gymtracker.oauth.provider import AgentOAuthProvider
from gymtracker.ratelimit import enforce

router = APIRouter(prefix="/oauth", tags=["oauth"])
well_known_router = APIRouter(tags=["oauth"])  # outside `/api/v1`: the address is a standard


def oauth_provider(request: Request, at: NowDep, limits: LimitsDep) -> AgentOAuthProvider:
    documents = request.app.state.client_documents
    # Abstract until Task 3 adds codes and tokens; mypy then asks to remove this comment.
    return AgentOAuthProvider(  # type: ignore[abstract]
        documents, limits, at, client_network(request)
    )


ProviderDep = Annotated[AgentOAuthProvider, Depends(oauth_provider)]


@well_known_router.get(METADATA_PATH, response_class=Response)
async def metadata(request: Request, settings: SettingsDep) -> Response:
    return await MetadataHandler(authorization_server_metadata(settings)).handle(request)


def _refused_registration(why: str) -> Response:
    refusal = RegistrationErrorResponse(error="invalid_client_metadata", error_description=why)
    return PydanticJSONResponse(refusal, status_code=400)


@router.post("/register", status_code=201, response_class=Response)
async def register(request: Request, provider: ProviderDep, limits: LimitsDep) -> Response:
    """An agent without a document registers itself (RFC 7591)."""
    enforce((limits.register_client_per_ip, client_network(request)))
    # JSON only: any web page may make its visitors send plain text here, but not JSON.
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if media_type != "application/json":
        return _refused_registration("The registration must be application/json")
    if len(await request.body()) > MAX_DOCUMENT_BYTES:
        return _refused_registration("The registration is too big")
    options = ClientRegistrationOptions(enabled=True)
    return await RegistrationHandler(provider, options).handle(request)
