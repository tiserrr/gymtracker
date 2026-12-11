"""Migration helpers that put a table under row-level security (RLS).

The policy compares each row's `user_id` with the `app.user_id` setting that `user_db()` sets
for the transaction. Without that setting no row matches, so a forgotten filter in application
code returns nothing instead of leaking another user's data.
"""

from alembic import op

# `set_config(..., true)` leaves the setting as an empty string (not NULL) after the
# transaction ends, and '' cannot be cast to uuid. NULLIF turns it back into NULL, which
# matches no row.
CURRENT_USER_ID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
OWN_ROW = f"user_id = {CURRENT_USER_ID}"

# The policies `shared_rows_policies` creates, by name.
SHARED_ROWS_POLICIES = ("user_read", "user_insert", "user_update", "user_delete")


def enable_user_rls(table: str, *, allow_global_rows: bool = False) -> None:
    """Enable and force RLS on `table`, which must have a `user_id` column.

    FORCE makes the policy apply to the table owner too. With `allow_global_rows`, rows whose
    `user_id` is NULL (shared reference data) are readable by everyone, but only the owner role
    (which bypasses RLS, see deploy/postgres-roles.sh) can add, change or remove them.
    """
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    if allow_global_rows:
        shared_rows_policies(table)
    else:
        op.execute(
            f"CREATE POLICY user_isolation ON {table} USING ({OWN_ROW}) WITH CHECK ({OWN_ROW})"
        )


def shared_rows_policies(table: str) -> None:
    """Read your own rows and the shared ones; write only your own.

    One policy per command, because one `FOR ALL` policy whose USING also admits shared rows
    would let any user's UPDATE or DELETE reach them too.
    """
    op.execute(
        f"CREATE POLICY user_read ON {table} FOR SELECT USING ({OWN_ROW} OR user_id IS NULL)"
    )
    op.execute(f"CREATE POLICY user_insert ON {table} FOR INSERT WITH CHECK ({OWN_ROW})")
    op.execute(
        f"CREATE POLICY user_update ON {table} FOR UPDATE USING ({OWN_ROW}) WITH CHECK ({OWN_ROW})"
    )
    op.execute(f"CREATE POLICY user_delete ON {table} FOR DELETE USING ({OWN_ROW})")
