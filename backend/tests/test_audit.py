"""The audit log is append-only for the API: its role may add entries, never change or remove
them, so a compromised API cannot erase its own tracks."""

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.exc import ProgrammingError

from conftest import MakeUser
from gymtracker.audit.models import AuditLog
from gymtracker.audit.service import AuditAction, record
from gymtracker.db.engine import system_db
from gymtracker.users.models import User


async def test_app_role_can_append(make_user: MakeUser) -> None:
    user = await make_user()
    async with system_db() as db:
        await record(db, AuditAction.sign_in, actor=user.id, meta={"provider": "email"})

    async with system_db() as db:
        assert (await db.scalars(select(AuditLog.action))).all() == ["sign_in"]


async def test_app_role_cannot_change_entries(make_user: MakeUser) -> None:
    user = await make_user()
    async with system_db() as db:
        await record(db, AuditAction.sign_in, actor=user.id)

    with pytest.raises(ProgrammingError, match="permission denied"):
        async with system_db() as db:
            await db.execute(update(AuditLog).values(action="sign_out"))


async def test_app_role_cannot_delete_entries(make_user: MakeUser) -> None:
    user = await make_user()
    async with system_db() as db:
        await record(db, AuditAction.sign_in, actor=user.id)

    with pytest.raises(ProgrammingError, match="permission denied"):
        async with system_db() as db:
            await db.execute(delete(AuditLog))


async def test_deleting_a_user_still_unlinks_their_entries(make_user: MakeUser) -> None:
    """The `ON DELETE SET NULL` on the actor is run by PostgreSQL as the table owner, so it
    keeps working without the app role holding UPDATE."""
    user = await make_user()
    async with system_db() as db:
        await record(db, AuditAction.sign_in, actor=user.id)

    async with system_db() as db:
        await db.execute(delete(User).where(User.id == user.id))

    async with system_db() as db:
        assert (await db.scalars(select(AuditLog.actor_user_id))).all() == [None]
