"""Consent to health data (pain scores), which is separate from the terms and withdrawable.

Withdrawing deletes what the consent covered. The tables that hold such data belong to later
tasks, so they register a hook here instead of this module knowing about them.
"""

from collections.abc import Awaitable, Callable
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep, forbid_demo
from gymtracker.db.engine import user_db
from gymtracker.errors import ApiError
from gymtracker.users.models import User

router = APIRouter(prefix="/me/consent", tags=["me"])

# Each hook runs inside the withdrawing user's transaction, so row-level security limits it to
# their rows and it commits or rolls back together with the withdrawal.
HealthDataHook = Callable[[AsyncSession], Awaitable[None]]
on_health_consent_withdrawn: list[HealthDataHook] = []


@router.post("/health", status_code=204, response_class=Response)
async def give_health_consent(current: CurrentUserDep, at: NowDep) -> Response:
    async with user_db(current.id) as session:
        user = await session.get_one(User, current.id)
        if user.health_consent_at is None:
            user.health_consent_at = at
            await record(session, AuditAction.consent_given, actor=current.id, target="health")
    return Response(status_code=204)


# A demo account keeps its invented health data: its consent is part of the demo.
@router.delete(
    "/health", status_code=204, response_class=Response, dependencies=[Depends(forbid_demo)]
)
async def withdraw_health_consent(current: CurrentUserDep) -> Response:
    async with user_db(current.id) as session:
        user = await session.get_one(User, current.id)
        user.health_consent_at = None
        # Always run the hooks, even if consent was already off: clearing is idempotent.
        for hook in on_health_consent_withdrawn:
            await hook(session)
        await record(session, AuditAction.consent_withdrawn, actor=current.id, target="health")
    return Response(status_code=204)


async def has_health_consent(db: AsyncSession, user_id: UUID) -> bool:
    """As it is now: read again each time, never remembered."""
    given_at = await db.scalar(select(User.health_consent_at).where(User.id == user_id))
    return given_at is not None


async def require_health_consent(current: CurrentUserDep, session: DbDep) -> None:
    """Dependency: refuse with 403 `health_consent_required` unless consent has been given."""
    if not await has_health_consent(session, current.id):
        raise ApiError("health_consent_required", 403)
