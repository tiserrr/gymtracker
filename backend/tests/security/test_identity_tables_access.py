"""The identity and audit tables have no row-level security (ruling R1), so only a few modules
may touch them. Everywhere else, data goes through `user_db`, where PostgreSQL itself keeps
each user to their own rows.

This test reads the source: any mention of those tables, by SQL name or by model class,
outside the allowed modules fails.
"""

import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2] / "src" / "gymtracker"

# Table names (raw SQL) and the models mapped to them (SQLAlchemy).
IDENTITY_TABLES = re.compile(
    r"\b(auth_sessions|login_tokens|auth_identities|audit_log"
    r"|AuthSession|LoginToken|AuthIdentity|AuditLog)\b"
)
ALLOWED = ("auth/", "audit/", "users/delete.py", "demo/service.py")


def offending_lines() -> list[str]:
    found = []
    for path in sorted(SOURCE.rglob("*.py")):
        relative = path.relative_to(SOURCE).as_posix()
        if relative.startswith(ALLOWED):
            continue
        for number, line in enumerate(path.read_text("utf-8").splitlines(), start=1):
            if IDENTITY_TABLES.search(line):
                found.append(f"{relative}:{number}: {line.strip()}")
    return found


def test_identity_and_audit_tables_only_in_allowed_modules() -> None:
    assert offending_lines() == []


def test_the_check_sees_the_tables() -> None:
    """Guards the pattern: the models themselves must be found, or the check proves nothing."""
    models = (SOURCE / "auth" / "models.py").read_text("utf-8")

    for table in ("auth_sessions", "login_tokens", "auth_identities"):
        assert IDENTITY_TABLES.search(f'__tablename__ = "{table}"')
    assert len(IDENTITY_TABLES.findall(models)) >= 6
