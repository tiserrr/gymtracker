"""Workout sessions, performed sets and learned time corrections.

Revision ID: 0004
Revises: 0003
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from gymtracker.db.rls import enable_user_rls

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def _timestamp(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    # Ids are made by the client (so sync can be repeated safely): no server default.
    op.create_table(
        "workout_sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("plan_id", sa.Uuid()),
        sa.Column("plan_revision_id", sa.Uuid()),
        sa.Column("workout_id", sa.String(), nullable=False),
        sa.Column("workout_name", sa.String(), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        _timestamp("started_at"),
        _timestamp("ended_at", nullable=True),
        sa.Column("predicted_s", sa.Integer()),
        _timestamp("client_updated_at"),
        _timestamp("server_updated_at"),
        sa.Column("pace_learned", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.CheckConstraint(
            "status IN ('active', 'finished', 'abandoned')", name="ck_workout_sessions_status"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_workout_sessions_user_id_users", ondelete="CASCADE"
        ),
        # Plans are archived, never deleted, except with the whole account; SET NULL keeps a
        # session readable even then for as long as it exists.
        sa.ForeignKeyConstraint(
            ["plan_id"], ["plans.id"], name="fk_workout_sessions_plan_id_plans", ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["plan_revision_id"],
            ["plan_revisions.id"],
            name="fk_workout_sessions_plan_revision_id_plan_revisions",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_workout_sessions"),
        sa.UniqueConstraint("id", "user_id", name="uq_workout_sessions_id_user_id"),
    )
    op.create_index(
        "ix_workout_sessions_user_id_started_at",
        "workout_sessions",
        ["user_id", sa.text("started_at DESC")],
    )
    enable_user_rls("workout_sessions")

    op.create_table(
        "performed_sets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("item_id", sa.String(), nullable=False),
        sa.Column("section_id", sa.String()),
        sa.Column("exercise_slug", sa.String(), nullable=False),
        sa.Column("set_index", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("side", sa.String()),
        sa.Column("weight_kg", sa.Numeric(7, 3)),
        sa.Column("reps", sa.Integer()),
        sa.Column("duration_s", sa.Integer()),
        sa.Column("distance_m", sa.Integer()),
        sa.Column("pain", sa.SmallInteger()),
        sa.Column("note", sa.String()),
        sa.Column("rest_taken_s", sa.Integer()),
        _timestamp("started_at"),
        _timestamp("completed_at"),
        sa.Column("deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        _timestamp("client_updated_at"),
        sa.CheckConstraint("kind IN ('warmup', 'working')", name="ck_performed_sets_kind"),
        sa.CheckConstraint("side IN ('left', 'right')", name="ck_performed_sets_side"),
        sa.CheckConstraint("pain BETWEEN 0 AND 10", name="ck_performed_sets_pain"),
        sa.CheckConstraint("char_length(note) <= 500", name="ck_performed_sets_note_length"),
        sa.CheckConstraint(
            "completed_at >= started_at", name="ck_performed_sets_completed_after_start"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_performed_sets_user_id_users", ondelete="CASCADE"
        ),
        # Foreign-key checks are not subject to row-level security, so a plain key on
        # session_id would let a set join another user's session. Keying on (session, user)
        # makes the database itself refuse that.
        sa.ForeignKeyConstraint(
            ["session_id", "user_id"],
            ["workout_sessions.id", "workout_sessions.user_id"],
            name="fk_performed_sets_session_id_workout_sessions",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_performed_sets"),
    )
    op.create_index(
        "ix_performed_sets_user_id_exercise_slug_completed_at",
        "performed_sets",
        ["user_id", "exercise_slug", sa.text("completed_at DESC")],
    )
    op.create_index("ix_performed_sets_session_id", "performed_sets", ["session_id"])
    enable_user_rls("performed_sets")

    op.create_table(
        "time_corrections",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("exercise_slug", sa.String(), nullable=False),
        sa.Column("ratios", postgresql.ARRAY(sa.Numeric(6, 3)), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_time_corrections_user_id_users", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "exercise_slug", name="pk_time_corrections"),
    )
    enable_user_rls("time_corrections")


def downgrade() -> None:
    op.drop_table("time_corrections")
    op.drop_table("performed_sets")
    op.drop_table("workout_sessions")
