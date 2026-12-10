"""Migration helper that puts a table under row-level security (RLS).

The policy compares each row's `user_id` with the `app.user_id` setting that `user_db()` sets
for the transaction. Without that setting no row matches, so a forgotten filter in application
code returns nothing instead of leaking another user's data.
"""

from alembic import op

# `set_config(..., true)` leaves the setting as an empty string (not NULL) after the
# transaction ends, and '' cannot be cast to uuid. NULLIF turns it back into NULL, which
# matches no row.
CURRENT_USER_ID = "NULLIF(current_setting('app.user_id', true), '')::uuid"


def enable_user_rls(table: str, *, allow_global_rows: bool = False) -> None:
    """Enable and force RLS on `table`, which must have a `user_id` column.

    FORCE makes the policy apply to the table owner too. With `allow_global_rows`, rows whose
    `user_id` is NULL (shared reference data) are readable by everyone, but writes always need
    `user_id` to be the current user.
    """
    using = f"user_id = {CURRENT_USER_ID}"
    if allow_global_rows:
        using = f"{using} OR user_id IS NULL"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY user_isolation ON {table} "
        f"USING ({using}) WITH CHECK (user_id = {CURRENT_USER_ID})"
    )
