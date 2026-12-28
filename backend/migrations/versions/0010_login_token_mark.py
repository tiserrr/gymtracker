"""An emailed sign-in link remembers whether the person was connecting an agent: yes or no.

If the link is opened in another browser, the page can then say that the agent waits in the first
one. Not which agent, and not the request's id: nothing more is needed.

Revision ID: 0010
Revises: 0009
"""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "login_tokens",
        sa.Column("connecting_agent", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("login_tokens", "connecting_agent")
