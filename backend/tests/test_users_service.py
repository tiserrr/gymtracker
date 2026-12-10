"""Creating users: the first sign-in must be safe when two requests race."""

import asyncio

import pytest
from sqlalchemy import func, select

from gymtracker.auth.models import AuthIdentity
from gymtracker.db.engine import system_db
from gymtracker.users.models import User
from gymtracker.users.service import find_or_create_user


async def first_sign_in(email: str, provider: str, subject: str) -> User:
    async with system_db() as db:
        return await find_or_create_user(db, email=email, provider=provider, subject=subject)


@pytest.mark.parametrize(
    ("provider", "subject"), [("email", "ada@example.org"), ("google", "google-sub-1")]
)
async def test_concurrent_first_sign_ins_make_one_user(provider: str, subject: str) -> None:
    users = await asyncio.gather(
        *(first_sign_in("ada@example.org", provider, subject) for _ in range(5))
    )

    assert len({user.id for user in users}) == 1
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 1
        identities = (await db.scalars(select(AuthIdentity))).all()
    assert [(i.provider, i.subject) for i in identities] == [(provider, subject)]
