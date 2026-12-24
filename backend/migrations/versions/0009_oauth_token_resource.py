"""What a token is for, and whether an agent's own site stopped vouching for it.

`oauth_tokens.resource` is the address of the server a token was made for, checked on every call.
Agents are still switched off everywhere, so there are no tokens yet that would lack it.

Revision ID: 0009
Revises: 0008
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("DELETE FROM oauth_tokens")  # of a developer's tries, if any
    op.add_column("oauth_tokens", sa.Column("resource", sa.String(), nullable=False))
    op.add_column("oauth_clients", sa.Column("document_refused_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("oauth_clients", "document_refused_at")
    op.drop_column("oauth_tokens", "resource")
