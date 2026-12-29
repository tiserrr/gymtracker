"""Writing the audit log. Entries name what happened and who did it, never health details,
tokens or email addresses."""

from enum import StrEnum
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.models import AuditLog


class AuditAction(StrEnum):
    sign_in = "sign_in"
    sign_out = "sign_out"
    account_deleted = "account_deleted"
    data_exported = "data_exported"
    consent_given = "consent_given"
    consent_withdrawn = "consent_withdrawn"
    demo_created = "demo_created"
    plan_reverted = "plan_reverted"
    # Agents. The target is the connection.
    agent_connected = "agent_connected"
    agent_permissions_reduced = "agent_permissions_reduced"  # never which: only that it was done
    agent_revoked = "agent_revoked"
    agent_plan_change = "agent_plan_change"  # which plan and revision, never what is in it
    agent_token_reuse = "agent_token_reuse"  # a code or token used twice: probably copied


async def record(
    db: AsyncSession,
    action: AuditAction,
    *,
    actor: UUID | None,
    target: str | None = None,
    meta: dict[str, str] | None = None,
) -> None:
    """Add an entry in the caller's transaction, so it commits or rolls back with the action."""
    db.add(AuditLog(actor_user_id=actor, action=action.value, target=target, meta=meta))
