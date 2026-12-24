"""How an agent finds out how to sign in here (RFC 8414), at `/.well-known/`.

Built by us rather than by the library's `build_metadata`, which advertises client secrets and
fixed addresses, and not the two things agents look for: that an agent may identify itself with
the address of a document, and that our answers say who they come from (`iss`, RFC 9207).
"""

from mcp.shared.auth import OAuthMetadata
from pydantic import AnyHttpUrl

from gymtracker.config import Settings
from gymtracker.oauth.scopes import OFFERED

METADATA_PATH = "/.well-known/oauth-authorization-server"


def issuer_of(settings: Settings) -> str:
    """Who our answers say they come from. Agents compare it character for character."""
    return settings.public_url.rstrip("/")


def authorization_server_metadata(settings: Settings) -> OAuthMetadata:
    issuer = issuer_of(settings)

    def endpoint(name: str) -> AnyHttpUrl:
        return AnyHttpUrl(f"{issuer}/api/v1/oauth/{name}")

    return OAuthMetadata.model_validate(
        {
            "issuer": issuer,  # as text, so no slash is added: agents compare it exactly
            "authorization_endpoint": endpoint("authorize"),
            "token_endpoint": endpoint("token"),
            "registration_endpoint": endpoint("register"),
            "revocation_endpoint": endpoint("revoke"),
            "scopes_supported": [scope.value for scope in OFFERED],
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            # Public clients only: a secret inside a program on people's computers is none.
            "token_endpoint_auth_methods_supported": ["none"],
            "revocation_endpoint_auth_methods_supported": ["none"],
            "code_challenge_methods_supported": ["S256"],
            "client_id_metadata_document_supported": True,
            "authorization_response_iss_parameter_supported": True,
        }
    )
