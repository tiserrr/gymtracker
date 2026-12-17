"""Remember the day a plan was started.

`followed_since` is when the plan last became the active one: the waiting workout only counts
workouts from that day on. Plans that are active now count from the day they were created.

Revision ID: 0007
Revises: 0006
"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("plans", sa.Column("followed_since", sa.DateTime(timezone=True), nullable=True))
    op.execute("UPDATE plans SET followed_since = created_at WHERE is_active")


def downgrade() -> None:
    op.drop_column("plans", "followed_since")
