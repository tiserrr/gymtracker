"""Audit log of security-relevant actions (sign-in, consent, deletion, agent access).

No row-level security: only code in `audit/` reads or writes it. It never holds health details
or tokens.
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ForeignKey, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    at: Mapped[datetime] = mapped_column(server_default=text("now()"), index=True)
    # Kept (as NULL) after the user is deleted, so the trail survives account deletion.
    actor_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str]
    target: Mapped[str | None]
    meta: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
