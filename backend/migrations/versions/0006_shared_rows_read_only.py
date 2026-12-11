"""Shared library rows become read-only for users.

The exercise tables had one policy for every command, "own rows or shared rows". Its USING
part also governs UPDATE and DELETE, so any user's transaction could change or delete the
shared library (rows with no `user_id`). Now there is one policy per command: everyone reads
their own and the shared rows, but writes only their own. Only the owner role, which bypasses
row-level security, seeds the shared rows.

A database created after this change already gets these policies from migration 0002 (it uses
the same helper), so the upgrade drops whichever policies exist before creating them.

Revision ID: 0006
Revises: 0005
"""

from alembic import op

from gymtracker.db.rls import SHARED_ROWS_POLICIES, shared_rows_policies

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

TABLES = ("exercises", "exercise_texts", "exercise_substitutions")
# The policy before this migration, written out so the downgrade does not depend on the helper.
CURRENT_USER_ID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
OLD_USING = f"user_id = {CURRENT_USER_ID} OR user_id IS NULL"
OLD_CHECK = f"user_id = {CURRENT_USER_ID}"


def _drop_policies(table: str) -> None:
    for name in ("user_isolation", *SHARED_ROWS_POLICIES):
        op.execute(f"DROP POLICY IF EXISTS {name} ON {table}")


def upgrade() -> None:
    for table in TABLES:
        _drop_policies(table)
        shared_rows_policies(table)


def downgrade() -> None:
    for table in TABLES:
        _drop_policies(table)
        op.execute(
            f"CREATE POLICY user_isolation ON {table} USING ({OLD_USING}) WITH CHECK ({OLD_CHECK})"
        )
