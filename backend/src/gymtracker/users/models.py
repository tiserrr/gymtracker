"""Users and their settings."""

from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, Numeric, text
from sqlalchemy.dialects.postgresql import CITEXT, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base

# Smallest weight step per equipment type, in kg. Mirrored in the migration.
DEFAULT_INCREMENTS_JSON = (
    '{"barbell": 2.5, "dumbbell": 2.0, "machine": 5.0,'
    ' "cable": 2.5, "kettlebell": 4.0, "other": 1.0}'
)


class User(Base):
    __tablename__ = "users"

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    # citext compares case-insensitively, so Ada@x.org and ada@x.org are one account.
    email: Mapped[str] = mapped_column(CITEXT, unique=True)
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    is_demo: Mapped[bool] = mapped_column(server_default=text("false"))
    demo_expires_at: Mapped[datetime | None]
    terms_accepted_at: Mapped[datetime | None]
    # Separate, withdrawable consent for health data such as pain scores.
    health_consent_at: Mapped[datetime | None]
    # Another one, for "Pain and limits" in About you, which connected agents can read.
    limits_consent_at: Mapped[datetime | None]
    deleted_at: Mapped[datetime | None]


class UserSettings(Base):
    """Per-user preferences. Protected by row-level security."""

    __tablename__ = "user_settings"
    __table_args__ = (CheckConstraint("units IN ('kg', 'lb')", name="units"),)

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    units: Mapped[str] = mapped_column(server_default=text("'kg'"))
    timezone: Mapped[str] = mapped_column(server_default=text("'UTC'"))
    locale: Mapped[str] = mapped_column(server_default=text("'en'"))
    increments: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        # The formatted value is a constant of this module, never input, so the SQL-formatting
        # rules (ours and the registry's avoid-sqlalchemy-text) are silenced for this line.
        # nosemgrep
        server_default=text(f"'{DEFAULT_INCREMENTS_JSON}'::jsonb"),
    )
    default_seconds_per_rep: Mapped[Decimal] = mapped_column(
        Numeric(5, 2), server_default=text("3")
    )
    default_setup_s: Mapped[int] = mapped_column(server_default=text("60"))
