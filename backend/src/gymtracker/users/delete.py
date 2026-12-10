"""`DELETE /api/v1/me`: delete the account and everything in it (spec §5)."""

from uuid import uuid4

from fastapi import APIRouter, Response
from pydantic import BaseModel
from sqlalchemy import delete

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.deps import CurrentUserDep
from gymtracker.auth.models import LoginToken
from gymtracker.auth.sessions import clear_session_cookie
from gymtracker.db.engine import user_db
from gymtracker.errors import ApiError
from gymtracker.users.models import User

router = APIRouter(prefix="/me", tags=["me"])


class DeleteAccountRequest(BaseModel):
    confirm_email: str


@router.delete("", status_code=204, response_class=Response)
async def delete_account(body: DeleteAccountRequest, current: CurrentUserDep) -> Response:
    """Hard-delete the user row. Foreign keys with `ON DELETE CASCADE` remove everything that
    belongs to it (settings, identities, sessions and, in later tasks, plans and workouts).
    Those cascades are run by PostgreSQL itself, so row-level security does not block them.
    """
    if body.confirm_email.strip().lower() != current.email.lower():
        raise ApiError("confirm_mismatch", 400)
    async with user_db(current.id) as session:
        # Sign-in links are keyed by email address, not by user, so no foreign key reaches them.
        await session.execute(delete(LoginToken).where(LoginToken.email == current.email))
        # The audit entry names a random id, so it can never be tied back to the person.
        await record(session, AuditAction.account_deleted, actor=None, target=str(uuid4()))
        await session.execute(delete(User).where(User.id == current.id))
    response = Response(status_code=204)
    clear_session_cookie(response)
    return response
