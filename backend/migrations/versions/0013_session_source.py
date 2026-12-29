"""Who logged a workout, if not the person in the app, and whether the times in it are real.

A workout told to an agent has no real set times. Every workout from before came from the app and
has them. PostgreSQL adds a column with a fixed default without rewriting the table, so this is
quick on a big one, and the release before can go on writing while the new one starts.

Going back forgets both. After another upgrade a workout that was told counts as one of the app,
with its made-up times, so note their ids first if there are any.

Revision ID: 0013
Revises: 0012
"""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workout_sessions", sa.Column("logged_by", sa.Text()))
    op.add_column(
        "workout_sessions",
        sa.Column("times_known", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("workout_sessions", "times_known")
    op.drop_column("workout_sessions", "logged_by")
