"""What each agent did: one line per tool call, under row-level security.

Revision ID: 0011
Revises: 0010
"""

import sqlalchemy as sa
from alembic import op

from gymtracker.db.rls import enable_user_rls

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "agent_activity",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        # No foreign key: see the model.
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("connection_id", sa.Uuid(), nullable=False),
        sa.Column("tool", sa.String(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ok", sa.Boolean(), nullable=False),
        sa.Column("error_code", sa.String()),
        sa.Column("plan_revision_id", sa.Uuid()),
        sa.Column("session_id", sa.Uuid()),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["agent_connections.id"],
            name="fk_agent_activity_connection_id_agent_connections",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_agent_activity"),
    )
    op.create_index("ix_agent_activity_user_id_at", "agent_activity", ["user_id", "at"])
    op.create_index("ix_agent_activity_connection_id", "agent_activity", ["connection_id"])
    enable_user_rls("agent_activity")


def downgrade() -> None:
    op.drop_table("agent_activity")
