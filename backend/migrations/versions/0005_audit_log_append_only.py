"""The audit log becomes append-only for the app role.

The API may add entries but never change or remove them, so a compromised API cannot erase its
own tracks. Unlinking a deleted user (`ON DELETE SET NULL` on the actor) still works: PostgreSQL
runs that referential action as the table's owner, not as the app role.

Revision ID: 0005
Revises: 0004
"""

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

APP_ROLE = "gymtracker_app"


def upgrade() -> None:
    op.execute(f"REVOKE UPDATE, DELETE ON audit_log FROM {APP_ROLE}")


def downgrade() -> None:
    op.execute(f"GRANT UPDATE, DELETE ON audit_log TO {APP_ROLE}")
