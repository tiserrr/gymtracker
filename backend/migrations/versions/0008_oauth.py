"""What agents sign in with: clients, connections, requests, codes and tokens.

No row-level security, like the other sign-in tables: they are read before the user is known.
The app role gets its privileges from the default ones set in 0001.

Revision ID: 0008
Revises: 0007
"""

from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def _id() -> sa.Column[Any]:
    return sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False)


def _created_at() -> sa.Column[Any]:
    return sa.Column(
        "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
    )


def _time(name: str, *, nullable: bool = True) -> sa.Column[Any]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "oauth_clients",
        _id(),
        sa.Column("client_id", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("name", sa.String()),
        sa.Column("redirect_uris", sa.ARRAY(sa.String()), nullable=False),
        _time("metadata_expires_at"),
        _created_at(),
        sa.CheckConstraint("kind IN ('cimd', 'dcr')", name="ck_oauth_clients_kind"),
        sa.PrimaryKeyConstraint("id", name="pk_oauth_clients"),
        sa.UniqueConstraint("client_id", name="uq_oauth_clients_client_id"),
    )

    op.create_table(
        "agent_connections",
        _id(),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("oauth_client_id", sa.Uuid(), nullable=False),
        sa.Column("scopes", sa.ARRAY(sa.String()), nullable=False),
        _created_at(),
        _time("last_used_at"),
        _time("revoked_at"),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_agent_connections_user_id_users", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["oauth_client_id"],
            ["oauth_clients.id"],
            name="fk_agent_connections_oauth_client_id_oauth_clients",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_agent_connections"),
    )
    op.create_index("ix_agent_connections_user_id", "agent_connections", ["user_id"])
    op.create_index(
        "ix_agent_connections_oauth_client_id", "agent_connections", ["oauth_client_id"]
    )
    op.create_index(
        "uq_agent_connections_live",
        "agent_connections",
        ["user_id", "oauth_client_id"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
    )

    op.create_table(
        "oauth_requests",
        _id(),
        sa.Column("oauth_client_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid()),
        sa.Column("redirect_uri", sa.String(), nullable=False),
        sa.Column("scopes", sa.ARRAY(sa.String()), nullable=False),
        sa.Column("state", sa.String()),
        sa.Column("code_challenge", sa.String(), nullable=False),
        sa.Column("resource", sa.String(), nullable=False),
        _time("expires_at", nullable=False),
        _time("decided_at"),
        sa.ForeignKeyConstraint(
            ["oauth_client_id"],
            ["oauth_clients.id"],
            name="fk_oauth_requests_oauth_client_id_oauth_clients",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_oauth_requests_user_id_users", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_oauth_requests"),
    )
    op.create_index("ix_oauth_requests_oauth_client_id", "oauth_requests", ["oauth_client_id"])
    op.create_index("ix_oauth_requests_user_id", "oauth_requests", ["user_id"])

    op.create_table(
        "oauth_codes",
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("connection_id", sa.Uuid(), nullable=False),
        _time("expires_at", nullable=False),
        _time("used_at"),
        sa.ForeignKeyConstraint(
            ["request_id"],
            ["oauth_requests.id"],
            name="fk_oauth_codes_request_id_oauth_requests",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["agent_connections.id"],
            name="fk_oauth_codes_connection_id_agent_connections",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("code_hash", name="pk_oauth_codes"),
    )
    op.create_index("ix_oauth_codes_request_id", "oauth_codes", ["request_id"])
    op.create_index("ix_oauth_codes_connection_id", "oauth_codes", ["connection_id"])

    op.create_table(
        "oauth_tokens",
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("connection_id", sa.Uuid(), nullable=False),
        sa.Column("family_id", sa.Uuid(), nullable=False),
        _time("expires_at", nullable=False),
        _time("used_at"),
        _time("revoked_at"),
        sa.CheckConstraint("kind IN ('access', 'refresh')", name="ck_oauth_tokens_kind"),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["agent_connections.id"],
            name="fk_oauth_tokens_connection_id_agent_connections",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("token_hash", name="pk_oauth_tokens"),
    )
    op.create_index("ix_oauth_tokens_connection_id", "oauth_tokens", ["connection_id"])
    op.create_index("ix_oauth_tokens_family_id", "oauth_tokens", ["family_id"])


def downgrade() -> None:
    for table in (
        "oauth_tokens",
        "oauth_codes",
        "oauth_requests",
        "agent_connections",
        "oauth_clients",
    ):
        op.drop_table(table)
