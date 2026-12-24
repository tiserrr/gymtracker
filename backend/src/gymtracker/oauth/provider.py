"""Our half of the library's authorization server: where agents are looked up and kept.

The library's handlers call these methods. This part knows who an agent is; giving out codes and
tokens comes with the sign-in flow (stage 2, Task 3).
"""

from datetime import datetime

from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    OAuthAuthorizationServerProvider,
    RefreshToken,
    RegistrationError,
)
from mcp.shared.auth import OAuthClientInformationFull
from pydantic import AnyUrl

from gymtracker.db.engine import system_db
from gymtracker.oauth.cimd import ClientDocuments, is_document_address
from gymtracker.oauth.clients import (
    AgentClient,
    add_registered_client,
    as_agent_client,
    clean_name,
    find_client,
    has_live_connection,
    save_document_client,
)
from gymtracker.oauth.redirects import checked_redirects
from gymtracker.oauth.scopes import parse_scopes
from gymtracker.ratelimit import RateLimits, enforce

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
    """Made for one request: `caller` is who sent it, for the limits on fetching documents."""

    def __init__(
        self, documents: ClientDocuments, limits: RateLimits, at: datetime, caller: str
    ) -> None:
        self._documents = documents
        self._limits = limits
        self._at = at
        self._caller = caller

    async def get_client(self, client_id: str) -> AgentClient | None:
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
            document = await self._documents.fetch(
                client_id, caller=self._caller, connected=connected
            )
            if document is None:
                return None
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
