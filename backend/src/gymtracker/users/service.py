"""Creating users. Every way of signing up (email link, Google, demo) goes through here, so a
new user always gets an identity and a default settings row."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.models import AuthIdentity
from gymtracker.db.engine import set_current_user
from gymtracker.users.models import User, UserSettings


async def create_user(db: AsyncSession, *, email: str, provider: str, subject: str) -> User:
    """Insert a user, its sign-in identity and its default settings, in the caller's transaction.

    `db` comes from `system_db()`, which has no current user, and `user_settings` is protected
    by row-level security. So once the user's id exists, the transaction is switched to act as
    that user, which is exactly the one row the policy then lets us insert.
    """
    user = User(email=email)
    db.add(user)
    await db.flush()
    db.add(AuthIdentity(user_id=user.id, provider=provider, subject=subject))
    await set_current_user(db, user.id)
    db.add(UserSettings(user_id=user.id))
    await db.flush()
    return user


async def find_or_create_user(db: AsyncSession, *, email: str, provider: str, subject: str) -> User:
    """The user for a verified email address, created on first sign-in.

    Whoever proves they own the address (here, by opening the link) gets the account for it,
    whichever provider created it. A provider the user has not used before is linked.
    """
    user = await db.scalar(select(User).where(User.email == email))
    if user is None:
        return await create_user(db, email=email, provider=provider, subject=subject)
    identity = await db.scalar(
        select(AuthIdentity).where(
            AuthIdentity.provider == provider, AuthIdentity.subject == subject
        )
    )
    if identity is None:
        db.add(AuthIdentity(user_id=user.id, provider=provider, subject=subject))
    return user
