"""Sign-in identities: which `(provider, subject)` signs in as which user.

`subject` is the email address for emailed links and Google's stable account id (`sub`) for
Google. The table has no row-level security (ruling R1), so it is only reached from `auth/`.
"""

import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.models import AuthIdentity
from gymtracker.errors import ApiError
from gymtracker.users.models import User

logger = logging.getLogger(__name__)


class IdentityConflict(ApiError):
    """The identity already signs in as a different user. Only a race can get here (the
    identity is looked up first), and signing in as either user would be a guess."""

    def __init__(self) -> None:
        super().__init__("identity_conflict", 409)


async def user_for_identity(db: AsyncSession, provider: str, subject: str) -> User | None:
    return await db.scalar(
        select(User)
        .join(AuthIdentity, AuthIdentity.user_id == User.id)
        .where(AuthIdentity.provider == provider, AuthIdentity.subject == subject)
    )


def add_identity(db: AsyncSession, user_id: UUID, provider: str, subject: str) -> None:
    """For a user created in this transaction, who cannot have identities yet."""
    db.add(AuthIdentity(user_id=user_id, provider=provider, subject=subject))


async def link_identity(db: AsyncSession, user_id: UUID, provider: str, subject: str) -> None:
    """Make the identity sign in as `user_id`. Linking it again to the same user is a no-op.

    A request racing ours may link the identity first: `ON CONFLICT DO NOTHING` waits for its
    commit instead of failing. If it linked a different user, raise `IdentityConflict` (409),
    which rolls the caller's transaction back. Nothing personal is logged.
    """
    await db.execute(
        insert(AuthIdentity)
        .values(user_id=user_id, provider=provider, subject=subject)
        .on_conflict_do_nothing(index_elements=["provider", "subject"])
    )
    linked_to = await db.scalar(
        select(AuthIdentity.user_id).where(
            AuthIdentity.provider == provider, AuthIdentity.subject == subject
        )
    )
    if linked_to != user_id:
        logger.warning("A %s sign-in identity is already linked to another account", provider)
        raise IdentityConflict
