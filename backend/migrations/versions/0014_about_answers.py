"""What a person tells their coach, under row-level security, and the consent for the answer about
pain and limits, apart from the consent to pain scores.

The new column may be empty, so adding it rewrites no row. Going back deletes the answers and
forgets the consents.

Revision ID: 0014
Revises: 0013
"""

import sqlalchemy as sa
from alembic import op

from gymtracker.db.rls import enable_user_rls

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("limits_consent_at", sa.DateTime(timezone=True)))
    op.create_table(
        "about_answers",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("topic", sa.String(), nullable=False),
        sa.Column(
            "version", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column("text", sa.String(), nullable=False),
        sa.Column("written_by", sa.String(), nullable=False),
        sa.Column("agent", sa.String()),
        sa.Column("written_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("seen_at", sa.DateTime(timezone=True)),
        sa.Column("before_text", sa.String()),
        sa.Column("before_written_by", sa.String()),
        sa.Column("before_agent", sa.String()),
        sa.Column("before_written_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "topic IN ('goal', 'experience', 'days', 'place', 'likes', 'limits')",
            name="ck_about_answers_topic",
        ),
        sa.CheckConstraint(
            "char_length(text) BETWEEN 1 AND 500", name="ck_about_answers_text_length"
        ),
        sa.CheckConstraint("written_by IN ('you', 'agent')", name="ck_about_answers_written_by"),
        sa.CheckConstraint(
            "before_written_by IN ('you', 'agent')", name="ck_about_answers_before_written_by"
        ),
        sa.CheckConstraint(
            "(before_text IS NULL) = (before_written_by IS NULL)"
            " AND (before_text IS NULL) = (before_written_at IS NULL)",
            name="ck_about_answers_before_whole",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_about_answers_user_id_users",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "topic", name="pk_about_answers"),
    )
    enable_user_rls("about_answers")


def downgrade() -> None:
    op.drop_table("about_answers")
    op.drop_column("users", "limits_consent_at")
