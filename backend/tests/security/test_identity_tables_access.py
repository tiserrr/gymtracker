"""The identity and audit tables, and those agents sign in with, have no row-level security
(ruling R1), so only a few modules may touch them. Everywhere else, data goes
through `user_db`, where PostgreSQL itself keeps each user to their own rows.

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

# What an agent signs in with, read before the user is known.
AGENT_TABLES = re.compile(
    r"\b(oauth_(?:clients|requests|codes|tokens)|agent_connections"
    r"|OAuthClient|OAuthRequest|OAuthCode|StoredToken|AgentConnection)\b"
)
AGENTS_ALLOWED = ("oauth/", "agents/")
# A foreign key reads nothing: PostgreSQL only checks it. Each one is listed here by name.
POINTER = (
    'mcp_server/activity.py: ForeignKey("agent_connections.id", ondelete="CASCADE"), index=True'
)


def offending_lines(tables: re.Pattern[str], allowed: tuple[str, ...]) -> list[str]:
    found = []
    for path in sorted(SOURCE.rglob("*.py")):
        relative = path.relative_to(SOURCE).as_posix()
        if relative.startswith(allowed):
            continue
        for number, line in enumerate(path.read_text("utf-8").splitlines(), start=1):
            if tables.search(line):
                found.append(f"{relative}:{number}: {line.strip()}")
    return found


def test_identity_and_audit_tables_only_in_allowed_modules() -> None:
    assert offending_lines(IDENTITY_TABLES, ALLOWED) == []


def test_agent_tables_only_in_oauth_and_agents() -> None:
    found = offending_lines(AGENT_TABLES, AGENTS_ALLOWED)

    assert [re.sub(r":\d+:", ":", line) for line in found] == [POINTER]


def test_the_check_sees_the_tables() -> None:
    """Guards the pattern: the models themselves must be found, or the check proves nothing."""
    models = (SOURCE / "auth" / "models.py").read_text("utf-8")

    for table in ("auth_sessions", "login_tokens", "auth_identities"):
        assert IDENTITY_TABLES.search(f'__tablename__ = "{table}"')
    assert len(IDENTITY_TABLES.findall(models)) >= 6


def test_the_check_sees_every_agent_table() -> None:
    models = (SOURCE / "oauth" / "models.py").read_text("utf-8")
    tables = re.findall(r'__tablename__ = "(\w+)"', models)
    classes = re.findall(r"^class (\w+)\(Base\)", models, re.MULTILINE)

    assert len(tables) == len(classes) == 5
    for name in tables + classes:
        assert AGENT_TABLES.fullmatch(name), name
