"""`DELETE /api/v1/me`: delete the account and everything in it (spec §5)."""

from uuid import UUID, uuid4

from fastapi import APIRouter, Response
from pydantic import BaseModel
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.deps import CurrentUserDep
from gymtracker.auth.models import LoginToken
from gymtracker.auth.sessions import clear_session_cookie
from gymtracker.db.engine import user_db
from gymtracker.errors import ApiError
from gymtracker.oauth.cleanup import lock_sign_ins
from gymtracker.users.models import User

router = APIRouter(prefix="/me", tags=["me"])


class DeleteAccountRequest(BaseModel):
    confirm_email: str


async def hard_delete_user(db: AsyncSession, user_id: UUID, email: str) -> None:
    """Hard-delete the user row. Foreign keys with `ON DELETE CASCADE` remove everything that
    belongs to it (settings, identities, sessions, plans, workouts). Those cascades are run by
    PostgreSQL itself, so row-level security does not block them. Used by account deletion
    and by the demo cleanup, so both leave nothing behind in the same way.
    """
    await lock_sign_ins(db, user_id)
    # Sign-in links are keyed by email address, not by user, so no foreign key reaches them.
    await db.execute(delete(LoginToken).where(LoginToken.email == email))
    # The audit entry names a random id, so it can never be tied back to the person.
    await record(db, AuditAction.account_deleted, actor=None, target=str(uuid4()))
    await db.execute(delete(User).where(User.id == user_id))


@router.delete("", status_code=204, response_class=Response)
async def delete_account(body: DeleteAccountRequest, current: CurrentUserDep) -> Response:
    """Delete the account and everything in it."""
    if body.confirm_email.strip().lower() != current.email.lower():
        raise ApiError("confirm_mismatch", 400)
    async with user_db(current.id) as session:
        await hard_delete_user(session, current.id, current.email)
    response = Response(status_code=204)
    clear_session_cookie(response)
    return response
