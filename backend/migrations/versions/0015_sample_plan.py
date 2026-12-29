"""Mark the sample plan where it is loaded, so that nobody has to guess it by its name.

The column has a constant default, so adding it rewrites no row, and the release before can go on
writing while the new one starts. Sample plans loaded before are not marked: which they were was
never kept.

Revision ID: 0015
Revises: 0014
"""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "plans",
        sa.Column("is_sample", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("plans", "is_sample")
