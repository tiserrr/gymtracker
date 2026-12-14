"""Plans and their revisions.

Revision ID: 0003
Revises: 0002
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from gymtracker.db.rls import enable_user_rls

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "plans",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        # Foreign key added below, once plan_revisions exists.
        sa.Column("current_revision_id", sa.Uuid()),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("archived_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_plans_user_id_users", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_plans"),
    )
    op.create_index("ix_plans_user_id", "plans", ["user_id"])
    # One active plan per user: activation clears the others in the same transaction, and this
    # index makes any slip an error instead of two active plans.
    op.create_index(
        "uq_plans_one_active_per_user",
        "plans",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("is_active"),
    )
    enable_user_rls("plans")

    op.create_table(
        "plan_revisions",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("actor_kind", sa.String(), nullable=False),
        sa.Column("actor_label", sa.String(), nullable=False),
        sa.Column("reason", sa.String()),
        sa.Column("ops", postgresql.JSONB(), nullable=False),
        sa.Column("inverse_ops", postgresql.JSONB(), nullable=False),
        sa.Column("touched_ids", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(), nullable=False),
        sa.Column("undoes_revision_id", sa.Uuid()),
        sa.CheckConstraint("actor_kind IN ('user', 'agent', 'system')", name="actor_kind"),
        sa.ForeignKeyConstraint(
            ["plan_id"], ["plans.id"], name="fk_plan_revisions_plan_id_plans", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_plan_revisions_user_id_users", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["undoes_revision_id"],
            ["plan_revisions.id"],
            name="fk_plan_revisions_undoes_revision_id_plan_revisions",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_plan_revisions"),
        sa.UniqueConstraint("plan_id", "number", name="uq_plan_revisions_plan_id_number"),
    )
    enable_user_rls("plan_revisions")

    op.create_foreign_key(
        "fk_plans_current_revision_id_plan_revisions",
        "plans",
        "plan_revisions",
        ["current_revision_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint("fk_plans_current_revision_id_plan_revisions", "plans", type_="foreignkey")
    op.drop_table("plan_revisions")
    op.drop_table("plans")
