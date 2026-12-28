"""The addresses agents talk to, and the two with which the person answers them. Mounted only while
`agents_enabled` is on.

Thin routes of our own around the library's handlers. Its `create_auth_routes` would fix the
addresses and offer client secrets.
"""

from typing import Annotated, Any
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from mcp.server.auth.handlers.authorize import AuthorizationHandler
from mcp.server.auth.handlers.metadata import MetadataHandler
from mcp.server.auth.handlers.register import RegistrationErrorResponse, RegistrationHandler
from mcp.server.auth.handlers.revoke import RevocationHandler
from mcp.server.auth.handlers.token import TokenErrorResponse, TokenHandler
from mcp.server.auth.json_response import PydanticJSONResponse
from mcp.server.auth.middleware.client_auth import ClientAuthenticator
from mcp.server.auth.provider import construct_redirect_uri
from mcp.server.auth.settings import ClientRegistrationOptions
from pydantic import BaseModel
from sqlalchemy import Uuid, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import FormData

from gymtracker.auth.deps import CurrentUserDep, LimitsDep, NowDep, SettingsDep, forbid_demo
from gymtracker.clientip import client_network
from gymtracker.db.engine import system_db
from gymtracker.errors import ApiError
from gymtracker.oauth.cimd import MAX_ADDRESS_LENGTH, MAX_DOCUMENT_BYTES
from gymtracker.oauth.consent import allow, open_request
from gymtracker.oauth.metadata import METADATA_PATH, authorization_server_metadata, issuer_of
from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.oauth.provider import AgentOAuthProvider
from gymtracker.oauth.redirects import shown_host, stays_here
from gymtracker.oauth.scopes import Scope, lacks_reading
from gymtracker.ratelimit import RateLimits, enforce
from gymtracker.users.export import register_exporter

router = APIRouter(prefix="/oauth", tags=["oauth"])
well_known_router = APIRouter(tags=["oauth"])  # outside `/api/v1`: the address is a standard


def oauth_provider(
    request: Request, at: NowDep, limits: LimitsDep, *, outage_ok: bool = False
) -> AgentOAuthProvider:
    return AgentOAuthProvider(
        request.app.state.client_documents,
        limits,
        at,
        client_network(request),
        resource=request.app.state.settings.mcp_resource_url,
        outage_ok=outage_ok,
    )


def _provider(request: Request, at: NowDep, limits: LimitsDep) -> AgentOAuthProvider:
    return oauth_provider(request, at, limits)


def _provider_in_an_outage(request: Request, at: NowDep, limits: LimitsDep) -> AgentOAuthProvider:
    """For an agent that was let in before: its site being down must not disconnect it."""
    return oauth_provider(request, at, limits, outage_ok=True)


ProviderDep = Annotated[AgentOAuthProvider, Depends(_provider)]
TokenProviderDep = Annotated[AgentOAuthProvider, Depends(_provider_in_an_outage)]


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


_NOT_THE_AGENTS_FAULT = ("temporarily_unavailable", "server_error")


@router.get("/authorize", status_code=302, response_class=Response)
async def authorize(request: Request, provider: ProviderDep, settings: SettingsDep) -> Response:
    """An agent sends the person's browser here to ask for access.

    The library redirects to the agent only once the agent and the address are known to be good.
    Otherwise it answers with JSON, and we show our own page: the address that was sent may be a
    trap, so nobody is sent there. The same for a mistake of an agent that registered itself:
    anyone can do that, and would have a link on our address that leads to theirs (ADR 0008).
    """
    answer = await AuthorizationHandler(provider).handle(request)
    if provider.request_id is not None:
        return RedirectResponse(f"/connect?request={provider.request_id}", 302)
    back_to_the_agent = answer.headers.get("location")
    if back_to_the_agent is None:
        error = "redirect_not_allowed" if provider.client_found else "unknown_agent"
        return RedirectResponse(f"/connect?error={error}", 302)
    if not provider.vouched_for:
        sent = parse_qs(urlsplit(back_to_the_agent).query)["error"][0]
        error = "try_later" if sent in _NOT_THE_AGENTS_FAULT else "request_invalid"
        return RedirectResponse(f"/connect?error={error}", 302)
    # An error, so there is a query already. Every answer says who it is from (RFC 9207).
    issuer = urlencode({"iss": issuer_of(settings)})
    return RedirectResponse(f"{back_to_the_agent}&{issuer}", 302)


class RequestOut(BaseModel):
    client_name: str | None  # what the agent calls itself, so never a proof
    client_host: str | None  # the site that vouches for it; null if none does
    redirect_host: str
    local_only: bool  # the answer goes to a program on the person's own computer
    scopes: list[Scope]


@router.get("/requests/{request_id}", dependencies=[Depends(forbid_demo)])
async def read_request(request_id: UUID, current: CurrentUserDep, at: NowDep) -> RequestOut:
    """Who is asking, and for what. The first person to open it owns it, so a demo account may
    not: the request would be lost to the visitor's own account."""
    async with system_db() as db:
        request, client = await open_request(db, request_id, current.id, at)
        return RequestOut(
            client_name=client.name,
            client_host=urlsplit(client.client_id).hostname if client.kind == "cimd" else None,
            redirect_host=shown_host(request.redirect_uri),
            local_only=stays_here(request.redirect_uri),
            scopes=[Scope(scope) for scope in request.scopes],
        )


class Decision(BaseModel):
    allow: bool
    scopes: list[Scope] = []


class DecisionOut(BaseModel):
    redirect_to: str


@router.post("/requests/{request_id}/decision", dependencies=[Depends(forbid_demo)])
async def decide(
    request_id: UUID, body: Decision, current: CurrentUserDep, at: NowDep, settings: SettingsDep
) -> DecisionOut:
    """The person's answer, given once. The browser then takes it to the agent."""
    answer: dict[str, str]
    async with system_db() as db:
        request, _ = await open_request(db, request_id, current.id, at)
        if body.allow:
            granted = [scope for scope in request.scopes if scope in body.scopes]
            not_asked_for = len(granted) != len(set(body.scopes))
            if not granted or not_asked_for or lacks_reading(granted):
                raise ApiError("invalid_scopes", 400)
            answer = {"code": await allow(db, request, current.id, granted, at)}
        else:
            answer = {"error": "access_denied"}
        request.decided_at = at
    return DecisionOut(
        redirect_to=construct_redirect_uri(
            request.redirect_uri, **answer, state=request.state, iss=issuer_of(settings)
        )
    )


async def _agents_form(request: Request, limits: RateLimits) -> FormData:
    """What the agent sent, counted against its limit. The library then reads the same form.

    Only the kind of form OAuth uses. In a multipart one, each part may name its encoding, and
    Python has some that take many seconds for a small body: one stranger could stop the server.

    60 a minute for one agent from one address. Not for the agent alone: its id is no secret, so
    a stranger could use up the limit of an agent many people have connected.
    """
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if media_type != "application/x-www-form-urlencoded":
        raise HTTPException(400)
    form = await request.form()
    client_id = str(form.get("client_id", ""))[:MAX_ADDRESS_LENGTH]
    enforce((limits.agent_token_per_client, f"{client_network(request)} {client_id}"))
    return form


@router.post("/token", response_class=Response)
async def token(
    request: Request, provider: TokenProviderDep, limits: LimitsDep, settings: SettingsDep
) -> Response:
    """A code or a refresh token for new tokens."""
    form = await _agents_form(request, limits)
    # The library reads `resource` and does not check it.
    if form.get("resource") != settings.mcp_resource_url:
        wrong = TokenErrorResponse(
            error="invalid_target",
            error_description="resource must be the address of the MCP server",
        )
        return PydanticJSONResponse(wrong, status_code=400)
    answer: Response = await TokenHandler(provider, ClientAuthenticator(provider)).handle(request)
    return answer


@router.post("/revoke", response_class=Response)
async def revoke(request: Request, provider: TokenProviderDep, limits: LimitsDep) -> Response:
    """An agent signs itself out (RFC 7009). Other devices with the same agent stay connected."""
    await _agents_form(request, limits)
    return await RevocationHandler(provider, ClientAuthenticator(provider)).handle(request)


async def _export_connections(session: AsyncSession) -> list[dict[str, Any]]:
    """The caller's agents, without their tokens. This table has no row-level security, so the
    user is named here: the one this transaction acts for."""
    caller = cast(func.current_setting("app.user_id"), Uuid)
    rows = await session.execute(
        select(
            AgentConnection.id,
            OAuthClient.client_id,
            OAuthClient.name.label("client_name"),
            AgentConnection.scopes,
            AgentConnection.created_at,
            AgentConnection.last_used_at,
            AgentConnection.revoked_at,
        )
        .join(OAuthClient, OAuthClient.id == AgentConnection.oauth_client_id)
        .where(AgentConnection.user_id == caller)
        .order_by(AgentConnection.created_at)
    )
    return [dict(row._mapping) for row in rows]


register_exporter("agent_connections", _export_connections)
