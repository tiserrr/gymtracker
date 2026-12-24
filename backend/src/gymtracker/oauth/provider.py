"""Our half of the library's authorization server: where agents are looked up and kept.

The library's handlers call these methods, and check what they give back. The rules live elsewhere:
who an agent is in `clients.py` and `cimd.py`, the person's answer in `consent.py`, codes and
tokens in `grants.py`.
"""

import math
import re
from datetime import datetime
from typing import Any
from uuid import UUID

from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    AuthorizeError,
    OAuthAuthorizationServerProvider,
    RefreshToken,
    RegistrationError,
    TokenError,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from pydantic import AnyUrl
from sqlalchemy import select

from gymtracker.auth.tokens import hash_token
from gymtracker.db.engine import system_db
from gymtracker.oauth.cimd import ClientDocuments, DocumentRefused, is_document_address
from gymtracker.oauth.clients import (
    AgentClient,
    add_registered_client,
    as_agent_client,
    clean_name,
    find_client,
    has_live_connection,
    remember_refusal,
    save_document_client,
)
from gymtracker.oauth.consent import add_request
from gymtracker.oauth.grants import exchange_code, refresh, revoke
from gymtracker.oauth.models import (
    AgentConnection,
    OAuthClient,
    OAuthCode,
    OAuthRequest,
    StoredToken,
)
from gymtracker.oauth.redirects import checked_redirects
from gymtracker.oauth.scopes import parse_scopes
from gymtracker.ratelimit import RateLimits, enforce, hit_all

# SHA-256 in base64url, without the `=` at the end (RFC 7636 §4.2).
_S256_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_STATE_LENGTH = 2000

# Sent by some agents, and neither kept nor used here.
_NOT_KEPT = (
    "client_uri",
    "logo_uri",
    "contacts",
    "tos_uri",
    "policy_uri",
    "jwks_uri",
    "jwks",
    "software_id",
    "software_version",
)


class AgentOAuthProvider(
    OAuthAuthorizationServerProvider[AuthorizationCode, RefreshToken, AccessToken]
):
    """Made for one HTTP request.

    `caller` is who sent it, for the limits. `resource` is the address of our MCP server, the only
    one we give tokens for. `outage_ok`: while the site of an agent we know does not answer, what
    we stored of its document will do (ADR 0008).

    After the library's authorize handler, `client_found` and `request_id` say how far it came, and
    `vouched_for` whether the agent's own site has a document for it.
    """

    client_found = False
    vouched_for = False
    request_id: UUID | None = None

    def __init__(
        self,
        documents: ClientDocuments,
        limits: RateLimits,
        at: datetime,
        caller: str,
        *,
        resource: str,
        outage_ok: bool = False,
    ) -> None:
        self._documents = documents
        self._limits = limits
        self._at = at
        self._caller = caller
        self._resource = resource
        self._outage_ok = outage_ok

    async def get_client(self, client_id: str) -> AgentClient | None:
        client = await self._find(client_id)
        self.client_found = client is not None
        self.vouched_for = self.client_found and is_document_address(client_id)
        return client

    async def _find(self, client_id: str) -> AgentClient | None:
        """The agent with this id, fetching its document if we have none that is still good.

        The database is not held while we wait for someone else's server.
        """
        if not is_document_address(client_id):
            return await self._registered(client_id)
        async with self._documents.lock(client_id):
            async with system_db() as db:
                known = await find_client(db, client_id)
                connected = known is not None and await has_live_connection(db, known)
            if known and known.metadata_expires_at and known.metadata_expires_at > self._at:
                return as_agent_client(known)
            try:
                document = await self._documents.fetch(
                    client_id, caller=self._caller, connected=connected
                )
            except DocumentRefused as refusal:
                return await self._without_document(known, refusal) if known else None
            async with system_db() as db:
                saved = await save_document_client(
                    db,
                    client_id,
                    document.name,
                    document.redirect_uris,
                    at=self._at,
                    expires_at=self._at + document.keep_for,
                )
                return as_agent_client(saved)

    async def _without_document(
        self, known: OAuthClient, refusal: DocumentRefused
    ) -> AgentClient | None:
        """A bad answer is remembered. Otherwise the agent would be let through again as soon as
        we may not ask any more, or its site goes down."""
        if not refusal.is_outage:
            async with system_db() as db:
                await remember_refusal(db, known, self._at)
            return None
        if self._outage_ok and known.document_refused_at is None:
            return as_agent_client(known)
        return None

    async def _registered(self, client_id: str) -> AgentClient | None:
        if not (client_id.isascii() and client_id.isprintable()):
            return None  # none of ours, and PostgreSQL refuses some of these characters
        async with system_db() as db:
            row = await find_client(db, client_id)
        return as_agent_client(row) if row else None

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        """Keep an agent that registers itself. The library answers with `client_info` as we leave
        it, so it is changed to what we keep: a public client, without the secret the library made.
        """
        try:
            redirect_uris = checked_redirects(client_info.redirect_uris or [])
        except ValueError as problem:
            raise RegistrationError("invalid_redirect_uri", str(problem)) from None
        client_info.token_endpoint_auth_method = "none"
        client_info.client_secret = None
        client_info.client_secret_expires_at = None
        client_info.client_name = clean_name(client_info.client_name)
        client_info.redirect_uris = [AnyUrl(uri) for uri in redirect_uris]
        client_info.scope = " ".join(parse_scopes(client_info.scope))
        client_info.grant_types = ["authorization_code", "refresh_token"]
        client_info.response_types = ["code"]
        for field in _NOT_KEPT:
            setattr(client_info, field, None)
        # Counted here, so that only what is stored uses it up.
        enforce((self._limits.register_client_total, "all"))
        async with system_db() as db:
            await add_registered_client(
                db, client_info.client_id, client_info.client_name, redirect_uris, self._at
            )

    async def authorize(
        self, client: OAuthClientInformationFull, params: AuthorizationParams
    ) -> str:
        """Keep the request, for the person to answer. The library has checked who asks, where to
        go back to and the PKCE method. `routes.py` decides who is shown an error.

        They are raised outside `system_db()`: the library's errors cannot pass through a context
        manager, which would set their traceback, and they are frozen.
        """
        if not params.redirect_uri_provided_explicitly:
            raise AuthorizeError("invalid_request", "redirect_uri is required")
        if _S256_CHALLENGE.fullmatch(params.code_challenge) is None:
            raise AuthorizeError("invalid_request", "code_challenge is not an S256 challenge")
        state = params.state or ""
        if len(state) > MAX_STATE_LENGTH or not (state.isascii() and state.isprintable()):
            raise AuthorizeError("invalid_request", "state is too long, or not plain text")
        if params.resource != self._resource:
            raise AuthorizeError("invalid_target", "resource must be the address of the MCP server")
        if not hit_all(
            (self._limits.agent_request_per_ip, self._caller),
            (self._limits.agent_request_total, "all"),
        ):
            raise AuthorizeError("temporarily_unavailable", "Too many requests")
        async with system_db() as db:
            request_id = await add_request(db, client.client_id, params, self._resource, self._at)
        self.request_id = request_id
        return f"/connect?request={request_id}"

    # The three `load_` methods only look. Whether a code or token may still be used is decided
    # when it is, under a lock (`grants.py`). So the library is told nothing about the time it
    # runs out: it would compare that with a clock of its own.

    async def load_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: str
    ) -> AuthorizationCode | None:
        async with system_db() as db:
            found = await db.execute(
                select(OAuthRequest, OAuthClient.client_id)
                .join(OAuthCode, OAuthCode.request_id == OAuthRequest.id)
                .join(OAuthClient, OAuthClient.id == OAuthRequest.oauth_client_id)
                .where(OAuthCode.code_hash == hash_token(authorization_code))
            )
            row = found.one_or_none()
        if row is None:
            return None
        request, client_id = row
        return AuthorizationCode(
            code=authorization_code,
            scopes=request.scopes,
            expires_at=math.inf,
            client_id=client_id,
            code_challenge=request.code_challenge,
            redirect_uri=AnyUrl(request.redirect_uri),
            redirect_uri_provided_explicitly=True,
            resource=request.resource,
        )

    async def exchange_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode
    ) -> OAuthToken:
        async with system_db() as db:
            tokens = await exchange_code(db, authorization_code.code, self._resource, self._at)
        return _tokens_or_error(tokens)

    async def load_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: str
    ) -> RefreshToken | None:
        found = await self._load_token("refresh", refresh_token)
        return RefreshToken(token=refresh_token, **found) if found else None

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        """`scopes` may ask for fewer, and is not used: permissions belong to the connection. The
        answer says which ones the token has."""
        async with system_db() as db:
            tokens = await refresh(db, refresh_token.token, self._resource, self._at, self._limits)
        return _tokens_or_error(tokens)

    async def load_access_token(self, token: str) -> AccessToken | None:
        """For revoking. A call to the MCP server is checked with `verify_access_token`."""
        found = await self._load_token("access", token)
        return AccessToken(token=token, **found) if found else None

    async def _load_token(self, kind: str, token: str) -> dict[str, Any] | None:
        async with system_db() as db:
            found = await db.execute(
                select(OAuthClient.client_id, AgentConnection.scopes, StoredToken.resource)
                .join(AgentConnection, AgentConnection.oauth_client_id == OAuthClient.id)
                .join(StoredToken, StoredToken.connection_id == AgentConnection.id)
                .where(StoredToken.token_hash == hash_token(token), StoredToken.kind == kind)
            )
            row = found.one_or_none()
        return dict(row._mapping) if row else None

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        async with system_db() as db:
            await revoke(db, token.token, self._at)


def _tokens_or_error(result: OAuthToken | TokenError) -> OAuthToken:
    """Raised here, after the transaction: what was revoked stays revoked."""
    if isinstance(result, TokenError):
        raise result
    return result
