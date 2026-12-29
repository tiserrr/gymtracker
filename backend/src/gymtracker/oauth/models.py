"""What agents sign in with: who they are, what each person allowed, and their codes and tokens.

These tables have no row-level security: they are read before the user is known (to find whose
token this is). So only code in `oauth/` and `agents/` touches them, which a test enforces. Codes
and tokens are stored as SHA-256 hashes, never in the clear.
"""

from datetime import datetime
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import ARRAY, CheckConstraint, ForeignKey, Index, LargeBinary, String, text
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base


class OAuthClient(Base):
    """One agent program, such as an assistant's website. Not tied to a person."""

    __tablename__ = "oauth_clients"
    __table_args__ = (CheckConstraint("kind IN ('cimd', 'dcr')", name="kind"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    # What the agent calls itself: the address of its document (cimd), or the id it was given
    # when it registered (dcr).
    client_id: Mapped[str] = mapped_column(unique=True)
    kind: Mapped[str]
    name: Mapped[str | None]
    redirect_uris: Mapped[list[str]] = mapped_column(ARRAY(String))
    # When the document must be fetched again. Null for dcr: there is none.
    metadata_expires_at: Mapped[datetime | None]
    # Its site answered, and not with a good document. Null again once it does.
    document_refused_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))

    @property
    def host(self) -> str | None:
        """The site that vouches for it. None if none does: then its name is only a claim."""
        return urlsplit(self.client_id).hostname if self.kind == "cimd" else None


class AgentConnection(Base):
    """A person let an agent in, with these permissions. Kept after it is revoked, because the
    changes the agent made name it."""

    __tablename__ = "agent_connections"
    __table_args__ = (
        Index(
            "uq_agent_connections_live",
            "user_id",
            "oauth_client_id",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # No cascade: a client that someone connected cannot be deleted from under them.
    oauth_client_id: Mapped[UUID] = mapped_column(ForeignKey("oauth_clients.id"), index=True)
    scopes: Mapped[list[str]] = mapped_column(ARRAY(String))
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    last_used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]


class OAuthRequest(Base):
    """An agent asks to be let in, and waits for the person's answer."""

    __tablename__ = "oauth_requests"

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    oauth_client_id: Mapped[UUID] = mapped_column(
        ForeignKey("oauth_clients.id", ondelete="CASCADE"), index=True
    )
    # The first signed-in person to open the request. Null until then.
    user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    redirect_uri: Mapped[str]
    scopes: Mapped[list[str]] = mapped_column(ARRAY(String))
    state: Mapped[str | None]
    code_challenge: Mapped[str]
    resource: Mapped[str]
    expires_at: Mapped[datetime]
    decided_at: Mapped[datetime | None]


class OAuthCode(Base):
    """The one-time code an agent exchanges for its first tokens."""

    __tablename__ = "oauth_codes"

    code_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    request_id: Mapped[UUID] = mapped_column(
        ForeignKey("oauth_requests.id", ondelete="CASCADE"), index=True
    )
    connection_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_connections.id", ondelete="CASCADE"), index=True
    )
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]


class StoredToken(Base):
    """An access or refresh token (the name `OAuthToken` is the library's). Tokens that came from
    one code, by refreshing, are a family: they are revoked together."""

    __tablename__ = "oauth_tokens"
    __table_args__ = (CheckConstraint("kind IN ('access', 'refresh')", name="kind"),)

    token_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    kind: Mapped[str]
    connection_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_connections.id", ondelete="CASCADE"), index=True
    )
    family_id: Mapped[UUID] = mapped_column(index=True)  # the id of the request it began with
    resource: Mapped[str]  # the address of the server it was made for
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
