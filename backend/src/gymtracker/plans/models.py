"""Plan tables. A plan's content lives in its revisions as whole JSON documents (ADR 0003)."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, Index, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import Text

from gymtracker.db.base import Base


class Plan(Base):
    """One plan of a user. Its document is the snapshot of `current_revision_id`."""

    __tablename__ = "plans"
    __table_args__ = (
        # At most one active plan per user.
        Index(
            "uq_plans_one_active_per_user",
            "user_id",
            unique=True,
            postgresql_where=text("is_active"),
        ),
    )
    # Read server-made values (created_at) back on insert, so they can be used without a query.
    __mapper_args__ = {"eager_defaults": True}  # noqa: RUF012

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    is_active: Mapped[bool] = mapped_column(server_default=text("false"))
    # NULL only for the moment between inserting the plan and its first revision. The two
    # tables point at each other, so this foreign key is added after both exist.
    current_revision_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("plan_revisions.id", use_alter=True)
    )
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    archived_at: Mapped[datetime | None]
    # When the plan last became the active one; NULL while it has never been followed.
    followed_since: Mapped[datetime | None]
    # Loaded as the app's sample plan. It stays true when the person changes the plan: whether it
    # is still as we made it, `service.is_unchanged_sample` says.
    is_sample: Mapped[bool] = mapped_column(server_default=text("false"))


class PlanRevision(Base):
    """One saved change: the ops applied, how to reverse them, and the document after them."""

    __tablename__ = "plan_revisions"
    __table_args__ = (
        UniqueConstraint("plan_id", "number"),
        CheckConstraint("actor_kind IN ('user', 'agent', 'system')", name="actor_kind"),
    )
    __mapper_args__ = {"eager_defaults": True}  # noqa: RUF012

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))
    plan_id: Mapped[UUID] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"))
    # Repeats the plan's owner so this table can carry the same row-level security policy.
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    number: Mapped[int]  # 1, 2, 3, ... per plan
    created_at: Mapped[datetime] = mapped_column(server_default=text("now()"))
    actor_kind: Mapped[str]
    actor_label: Mapped[str]  # "You", or an agent connection's name in stage 2
    reason: Mapped[str | None]
    ops: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    inverse_ops: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    touched_ids: Mapped[list[str]] = mapped_column(ARRAY(Text))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)  # the PlanDocument after this change
    undoes_revision_id: Mapped[UUID | None] = mapped_column(ForeignKey("plan_revisions.id"))
    # What the change did, as `ChangeLine`s. Kept, because working it out again takes two whole
    # documents per change. None: made before these were kept.
    summary: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))
    # When the person looked at a change an agent made; asked for agents' changes only.
    seen_at: Mapped[datetime | None]
