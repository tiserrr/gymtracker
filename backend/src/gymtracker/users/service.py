"""Creating users. Every way of signing up (email link, Google, demo) goes through here, so a
new user always gets an identity and a default settings row."""

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.models import AuthIdentity
from gymtracker.db.engine import set_current_user
from gymtracker.users.models import User, UserSettings


async def _add_default_settings(db: AsyncSession, user: User) -> None:
    """`user_settings` is protected by row-level security and `db` (from `system_db()`) has no
    current user. So the transaction is switched to act as the new user, which is exactly the
    one row the policy then lets us insert."""
    await set_current_user(db, user.id)
    db.add(UserSettings(user_id=user.id))
    await db.flush()


async def create_user(db: AsyncSession, *, email: str, provider: str, subject: str) -> User:
    """Insert a user, its sign-in identity and its default settings, in the caller's transaction."""
    user = User(email=email)
    db.add(user)
    await db.flush()
    db.add(AuthIdentity(user_id=user.id, provider=provider, subject=subject))
    await _add_default_settings(db, user)
    return user


async def find_or_create_user(db: AsyncSession, *, email: str, provider: str, subject: str) -> User:
    """The user for a verified email address, created on first sign-in.

    A known `(provider, subject)` identity wins. Otherwise whoever proves they own the address
    (by opening the link, or through Google) gets the account for it, whichever provider
    created it, and the new provider is linked.

    Two first sign-ins for the same person can arrive together. So both inserts use
    `ON CONFLICT DO NOTHING`: the loser waits for the winner's commit, inserts nothing, and
    then reads the winner's row instead of failing on the unique constraint.
    """
    by_identity = await db.scalar(
        select(User)
        .join(AuthIdentity, AuthIdentity.user_id == User.id)
        .where(AuthIdentity.provider == provider, AuthIdentity.subject == subject)
    )
    if by_identity is not None:
        return by_identity

    created_id = await db.scalar(
        insert(User)
        .values(email=email)
        .on_conflict_do_nothing(index_elements=["email"])
        .returning(User.id)
    )
    if created_id is not None:
        user = await db.get_one(User, created_id)
        await _add_default_settings(db, user)
    else:
        existing = await db.scalar(select(User).where(User.email == email))
        if existing is None:  # unreachable: a conflict means the row exists
            raise RuntimeError("user vanished during sign-in")
        user = existing
    await db.execute(
        insert(AuthIdentity)
        .values(user_id=user.id, provider=provider, subject=subject)
        .on_conflict_do_nothing(index_elements=["provider", "subject"])
    )
    return user
