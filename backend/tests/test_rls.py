"""Row-level security: a user only ever sees and writes their own rows."""

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncEngine

from gymtracker.db.engine import system_db, user_db
from gymtracker.users.models import User, UserSettings


async def insert_settings_as_owner(owner_engine: AsyncEngine, *users: User) -> None:
    """Insert a settings row per user over the owner connection, bypassing the app role.

    The owner is a superuser in dev and CI, which skips RLS. Setting `app.user_id` as well keeps
    this working if the owner is an ordinary role, because FORCE applies RLS to owners too.
    """
    async with owner_engine.begin() as conn:
        for user in users:
            await conn.execute(
                text("SELECT set_config('app.user_id', :id, true)"), {"id": str(user.id)}
            )
            await conn.execute(
                text("INSERT INTO user_settings (user_id) VALUES (:id)"), {"id": user.id}
            )


async def test_rows_invisible_without_user(
    two_users: tuple[User, User], owner_engine: AsyncEngine
) -> None:
    await insert_settings_as_owner(owner_engine, two_users[0])
    async with system_db() as db:
        count = await db.scalar(select(func.count()).select_from(UserSettings))
    assert count == 0


async def test_user_sees_only_own_rows(
    two_users: tuple[User, User], owner_engine: AsyncEngine
) -> None:
    a, b = two_users
    await insert_settings_as_owner(owner_engine, a, b)
    async with user_db(a.id) as db:
        rows = (await db.scalars(select(UserSettings))).all()
    assert [row.user_id for row in rows] == [a.id]


async def test_user_id_does_not_leak_to_the_next_transaction(
    two_users: tuple[User, User], owner_engine: AsyncEngine
) -> None:
    a, _ = two_users
    await insert_settings_as_owner(owner_engine, a)
    async with user_db(a.id) as db:
        assert await db.scalar(select(func.count()).select_from(UserSettings)) == 1
    # Same pooled connection, new transaction: the setting is empty, so nothing is visible
    # (and the empty string must not make the policy's uuid cast fail).
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(UserSettings)) == 0


async def test_cannot_insert_for_other_user(two_users: tuple[User, User]) -> None:
    a, b = two_users
    with pytest.raises(ProgrammingError, match="row-level security"):
        async with user_db(a.id) as db:
            db.add(UserSettings(user_id=b.id))
            await db.flush()


async def test_user_can_insert_and_get_defaults_for_self(two_users: tuple[User, User]) -> None:
    a, _ = two_users
    async with user_db(a.id) as db:
        db.add(UserSettings(user_id=a.id))
    async with user_db(a.id) as db:
        settings = await db.scalar(select(UserSettings))
    assert settings is not None
    assert (settings.units, settings.timezone, settings.locale) == ("kg", "UTC", "en")
    assert settings.increments["barbell"] == 2.5
    assert settings.default_setup_s == 60
    assert float(settings.default_seconds_per_rep) == 3.0


async def test_app_role_cannot_bypass() -> None:
    async with system_db() as db:
        row = (
            await db.execute(
                text("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'gymtracker_app'")
            )
        ).one()
    assert row.rolbypassrls is False
    assert row.rolsuper is False
