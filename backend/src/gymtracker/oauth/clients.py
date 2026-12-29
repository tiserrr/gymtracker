"""An agent as the library sees it (`AgentClient`), and as it is kept (`oauth_clients`)."""

import re
from datetime import datetime

from mcp.shared.auth import InvalidRedirectUriError, OAuthClientInformationFull
from pydantic import AnyUrl
from sqlalchemy import exists, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.oauth.redirects import redirect_allowed
from gymtracker.oauth.scopes import parse_scopes

MAX_NAME_LENGTH = 100
# Drawn as nothing at all, though Python calls them printable: Hangul and Khmer fillers, the empty
# braille pattern, the grapheme joiner and the variation selectors.
_DRAWN_AS_NOTHING = re.compile(
    "[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\U000e0100-\U000e01ef]"
)


class AgentClient(OAuthClientInformationFull):
    """The library's client record, with our rules in the two checks it lets a server replace."""

    def validate_redirect_uri(self, redirect_uri: AnyUrl | None) -> AnyUrl:
        if redirect_uri is None:  # allowed when only one is registered
            return super().validate_redirect_uri(None)
        registered = [str(uri) for uri in self.redirect_uris or []]
        if not redirect_allowed(str(redirect_uri), registered):
            raise InvalidRedirectUriError("This redirect address is not registered")
        return redirect_uri

    def validate_scope(self, requested_scope: str | None) -> list[str]:
        return [scope.value for scope in parse_scopes(requested_scope)]


def clean_name(name: str | None) -> str | None:
    """A name chosen by a stranger, fit to show a person: no line breaks, and no invisible
    characters, which can turn the reading direction around. Null when nothing is left, and for
    "You": that is what the app calls the person ("You changed Friday")."""
    visible = "".join(char for char in name or "" if char.isprintable())
    visible = _DRAWN_AS_NOTHING.sub("", visible).strip()[:MAX_NAME_LENGTH]
    return None if visible.casefold() in ("", "you") else visible


def as_agent_client(row: OAuthClient) -> AgentClient:
    return AgentClient(
        client_id=row.client_id,
        client_name=row.name,
        redirect_uris=[AnyUrl(uri) for uri in row.redirect_uris],
        token_endpoint_auth_method="none",
    )


async def find_client(db: AsyncSession, client_id: str) -> OAuthClient | None:
    return await db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id))


async def has_live_connection(db: AsyncSession, client: OAuthClient) -> bool:
    live = exists().where(
        AgentConnection.oauth_client_id == client.id, AgentConnection.revoked_at.is_(None)
    )
    return bool(await db.scalar(select(live)))


async def add_registered_client(
    db: AsyncSession, client_id: str, name: str | None, redirect_uris: list[str], at: datetime
) -> None:
    db.add(
        OAuthClient(
            client_id=client_id, kind="dcr", name=name, redirect_uris=redirect_uris, created_at=at
        )
    )


async def remember_refusal(db: AsyncSession, client: OAuthClient, at: datetime) -> None:
    """The agent's site no longer has a good document for it."""
    await db.execute(
        update(OAuthClient).where(OAuthClient.id == client.id).values(document_refused_at=at)
    )


async def save_document_client(
    db: AsyncSession,
    client_id: str,
    name: str | None,
    redirect_uris: list[str],
    *,
    at: datetime,
    expires_at: datetime,
) -> OAuthClient:
    """Keep what the agent's document says, in place of what it said before."""
    said = {
        "name": name,
        "redirect_uris": redirect_uris,
        "metadata_expires_at": expires_at,
        "document_refused_at": None,
    }
    saved = await db.scalars(
        insert(OAuthClient)
        .values(client_id=client_id, kind="cimd", created_at=at, **said)
        .on_conflict_do_update(index_elements=[OAuthClient.client_id], set_=said)
        .returning(OAuthClient)
    )
    return saved.one()
