"""Creating users: the first sign-in must be safe when two requests race."""

import asyncio
import logging

import pytest
from sqlalchemy import func, select

from conftest import MakeUser
from gymtracker.auth.identities import IdentityConflict, link_identity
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


async def test_linking_an_identity_that_belongs_to_someone_else_is_refused(
    make_user: MakeUser, caplog: pytest.LogCaptureFixture
) -> None:
    owner, other = await make_user("ada@example.org"), await make_user("bo@example.org")
    async with system_db() as db:
        await link_identity(db, owner.id, "google", "google-sub-1")

    with pytest.raises(IdentityConflict), caplog.at_level(logging.WARNING):
        async with system_db() as db:
            await link_identity(db, other.id, "google", "google-sub-1")

    assert "already linked to another account" in caplog.text
    # Neither the address nor Google's account id is logged.
    assert "google-sub-1" not in caplog.text
    assert "@example.org" not in caplog.text


async def test_linking_the_same_identity_again_is_harmless(make_user: MakeUser) -> None:
    owner = await make_user("ada@example.org")
    for _ in range(2):
        async with system_db() as db:
            await link_identity(db, owner.id, "google", "google-sub-1")

    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(AuthIdentity)) == 1


async def test_racing_sign_ins_for_one_google_account_leave_no_orphan_user() -> None:
    """Google reports a different address on each (the address changed at Google between
    requests). One account must result, and every user must have a way to sign in."""

    async def attempt(n: int) -> User | None:
        try:
            return await first_sign_in(f"ada{n}@example.org", "google", "google-sub-1")
        except IdentityConflict:
            return None

    users = await asyncio.gather(*(attempt(n) for n in range(5)))

    assert len({user.id for user in users if user is not None}) == 1
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 1
        assert await db.scalar(select(func.count()).select_from(AuthIdentity)) == 1
