"""What each plan change did, in lines, and when the person saw a change an agent made.

Both columns may be empty, so adding them rewrites no row, and the release before can go on writing
while the new one starts. Changes made before keep an empty `summary`.

Revision ID: 0012
Revises: 0011
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("plan_revisions", sa.Column("summary", postgresql.JSONB()))
    op.add_column("plan_revisions", sa.Column("seen_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("plan_revisions", "seen_at")
    op.drop_column("plan_revisions", "summary")
