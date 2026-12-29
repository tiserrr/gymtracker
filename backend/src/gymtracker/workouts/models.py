"""Workout sessions, the sets done in them, and each user's learned pace per exercise.

Session and set ids are made by the phone (`crypto.randomUUID()`), so a set logged offline
keeps the same id however many times it is sent. That id is what makes sync safe to repeat.

A session keeps its own copy of the workout (`snapshot`) and every set names its exercise, so
history never depends on the plan as it is now: a plan can change or lose an exercise and the
finished sessions stay exactly as they were done (spec §9.2).
"""

from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Numeric,
    SmallInteger,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base

SESSION_STATUSES = ("active", "finished", "abandoned")


class WorkoutSession(Base):
    """One workout as done: when, from which plan revision, and the workout it followed."""

    __tablename__ = "workout_sessions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'finished', 'abandoned')", name="status"),
        # Lets performed_sets point at (id, user_id), so a set can only join its owner's session.
        UniqueConstraint("id", "user_id"),
        Index("ix_workout_sessions_user_id_started_at", "user_id", text("started_at DESC")),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)  # made by the client
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    plan_id: Mapped[UUID | None] = mapped_column(ForeignKey("plans.id", ondelete="SET NULL"))
    plan_revision_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("plan_revisions.id", ondelete="SET NULL")
    )
    workout_id: Mapped[str]
    workout_name: Mapped[str]
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)  # the Workout as prepared/performed
    status: Mapped[str]
    started_at: Mapped[datetime]
    ended_at: Mapped[datetime | None]
    predicted_s: Mapped[int | None]
    client_updated_at: Mapped[datetime]  # last-write-wins compares this
    server_updated_at: Mapped[datetime]
    # Set once the user's pace has been learned from this session, so a replayed or re-finished
    # session never counts twice. Not part of sync: the phone cannot set or clear it.
    pace_learned: Mapped[bool] = mapped_column(server_default=text("false"))
    # The agent the workout was told to, by the name it gave itself. None: logged in the app.
    # Neither of these two is part of sync either, so the phone cannot set or clear them.
    logged_by: Mapped[str | None]
    # False: only the day is real, not the times of its sets. Such a workout counts everywhere but
    # in the pace and the Time view, and its length is known only when it has an end.
    times_known: Mapped[bool] = mapped_column(server_default=text("true"))


class PerformedSet(Base):
    """One set as done. `deleted` is a tombstone, so a removal syncs like any other edit."""

    __tablename__ = "performed_sets"
    __table_args__ = (
        CheckConstraint("kind IN ('warmup', 'working')", name="kind"),
        CheckConstraint("side IN ('left', 'right')", name="side"),
        CheckConstraint("pain BETWEEN 0 AND 10", name="pain"),
        CheckConstraint("char_length(note) <= 500", name="note_length"),
        CheckConstraint("completed_at >= started_at", name="completed_after_start"),
        ForeignKeyConstraint(
            ["session_id", "user_id"],
            ["workout_sessions.id", "workout_sessions.user_id"],
            ondelete="CASCADE",
        ),
        Index(
            "ix_performed_sets_user_id_exercise_slug_completed_at",
            "user_id",
            "exercise_slug",
            text("completed_at DESC"),
        ),
        Index("ix_performed_sets_session_id", "session_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)  # made by the client
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    session_id: Mapped[UUID]
    item_id: Mapped[str]  # the plan item (or group member) it belongs to, from the snapshot
    section_id: Mapped[str | None]
    exercise_slug: Mapped[str]  # what was actually done (after a swap, the substitute)
    # Position within the item. The left and right halves of an "each" set share it.
    set_index: Mapped[int]
    kind: Mapped[str]
    side: Mapped[str | None]
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(7, 3))
    reps: Mapped[int | None]
    duration_s: Mapped[int | None]
    distance_m: Mapped[int | None]
    pain: Mapped[int | None] = mapped_column(SmallInteger)  # health data: needs consent
    note: Mapped[str | None]
    rest_taken_s: Mapped[int | None]
    started_at: Mapped[datetime]
    completed_at: Mapped[datetime]
    deleted: Mapped[bool] = mapped_column(server_default=text("false"))
    client_updated_at: Mapped[datetime]


class TimeCorrection(Base):
    """Actual / predicted time of an exercise in the user's last sessions (at most 10)."""

    __tablename__ = "time_corrections"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    exercise_slug: Mapped[str] = mapped_column(primary_key=True)
    ratios: Mapped[list[Decimal]] = mapped_column(ARRAY(Numeric(6, 3)))
