"""Sign-in identities, sessions and emailed sign-in links.

These tables have no row-level security: they are read before a user is known (to find who is
signing in). Only code in `auth/` touches them. Tokens are stored as hashes, never in the clear.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, LargeBinary, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import CITEXT
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base


class AuthIdentity(Base):
    """One way a user can sign in: a Google account or an email address."""

    __tablename__ = "auth_identities"
    __table_args__ = (
        CheckConstraint("provider IN ('google', 'email')", name="provider"),
        UniqueConstraint("provider", "subject"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str]
    # Google's stable account id, or the email address for the email provider.
    subject: Mapped[str]


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # SHA-256 of the cookie value; the cookie itself is never stored.
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    csrf_token: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    last_seen_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    expires_at: Mapped[datetime]
    user_agent: Mapped[str | None]


class LoginToken(Base):
    """A single-use emailed sign-in link."""

    __tablename__ = "login_tokens"

    token_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    email: Mapped[str] = mapped_column(CITEXT)
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
    # Asked for on the way to connecting an agent. Only yes or no: not which agent or request.
    connecting_agent: Mapped[bool] = mapped_column(server_default=text("false"))
