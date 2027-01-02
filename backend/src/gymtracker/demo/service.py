"""Creating, seeding and expiring demo accounts.

A demo is an ordinary user (`is_demo`, with an expiry) whose plan and twelve weeks of history
are made by `build_demo_history` and stored through the code a real user reaches: `create_plan`,
then `sync` for each session, oldest first (which runs `finish_session`, so the app learns the
user's pace the way it would have). Only the sets skip `sync`'s per-set upsert, for speed.

This module may touch the identity and audit tables, as the user is created and deleted here
(ruling R1).
"""

import asyncio
import logging
from collections import defaultdict
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.about.service import AnswerIn, Topic, save_own
from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.sessions import prune_expired
from gymtracker.clock import Clock
from gymtracker.db.engine import set_current_user, system_db
from gymtracker.demo.generator import DemoData, build_demo_history
from gymtracker.mcp_server.activity import prune_activity
from gymtracker.oauth.cleanup import prune_expired_sign_ins
from gymtracker.plans.service import Actor, activate, create_plan
from gymtracker.ratelimit import RateLimits
from gymtracker.users.delete import hard_delete_user
from gymtracker.users.models import User
from gymtracker.users.service import create_user
from gymtracker.workouts.models import PerformedSet
from gymtracker.workouts.sync import SetUpsert, SyncIn, sync

logger = logging.getLogger(__name__)

DEMO_LIFETIME = timedelta(hours=24)
DEMO_EMAIL_DOMAIN = "demo.invalid"  # a reserved name: no mail to it can ever be delivered
# Rate-limit keys must not outlive their window by more than 15 minutes (docs/privacy/dpia.md).
# So one round at its longest and the pause after it stay below that together.
MAINTENANCE_INTERVAL_S = 10 * 60
MAINTENANCE_TIMEOUT_S = 3 * 60.0
ACTIVITY_TIMEOUT_S = 60.0  # what agents did, person by person, after the rest
SETUP = Actor("system", "Demo setup")
# About an invented person, to go with the demo plan. Never Pain and limits.
ANSWERS = {
    Topic.goal: "Get stronger, and do ten pull-ups by summer.",
    Topic.experience: "Two years in the gym, on and off.",
    Topic.days: "Monday, Wednesday and Friday, about an hour each.",
    Topic.place: "A full gym.",
    Topic.likes: "Likes rowing. No burpees.",
}


# Held only for the short transaction that checks the cap and inserts the user (never while
# seeding), so two simultaneous requests cannot both take the last place.
DEMO_CREATION_LOCK = 7_301_013


async def lock_demo_creation(db: AsyncSession) -> None:
    await db.execute(select(func.pg_advisory_xact_lock(DEMO_CREATION_LOCK)))


async def live_demo_count(db: AsyncSession, now: datetime) -> int:
    return (
        await db.scalar(
            select(func.count()).select_from(User).where(User.is_demo, User.demo_expires_at > now)
        )
        or 0
    )


async def reserve_demo_user(db: AsyncSession, now: datetime) -> User:
    """Insert the demo user (with default settings) so it counts towards the cap at once.

    Step one of making a demo, in a short transaction that also holds the creation lock. The
    history is added afterwards by `seed_demo_user`, in a second transaction.
    """
    email = f"demo-{uuid4()}@{DEMO_EMAIL_DOMAIN}"
    user = await create_user(db, email=email, provider="email", subject=email)
    user.is_demo = True
    user.demo_expires_at = now + DEMO_LIFETIME
    user.terms_accepted_at = now
    # Needed so the invented pain scores are stored (sync drops them without consent).
    user.health_consent_at = now
    await db.flush()
    await record(db, AuditAction.demo_created, actor=user.id)  # no email: it is a throwaway
    return user


async def seed_demo_user(db: AsyncSession, user: User, now: datetime) -> None:
    """Step two: the plan and twelve weeks of history, as that user (row-level security)."""
    await set_current_user(db, user.id)
    await _seed_history(db, user.id, now)
    for topic, words in ANSWERS.items():
        await save_own(db, user.id, AnswerIn(topic=topic, text=words, version=None), now)


async def discard_demo_user(user: User) -> None:
    """Remove a demo whose seeding failed, so no empty demo is left behind."""
    async with system_db() as db:
        await hard_delete_user(db, user.id, user.email)


async def _seed_history(db: AsyncSession, user_id: UUID, now: datetime) -> None:
    data = build_demo_history(today=now.date(), owner=user_id)
    await store_history(db, user_id, data, now, actor=SETUP)


async def store_history(
    db: AsyncSession, user_id: UUID, data: DemoData, now: datetime, *, actor: Actor
) -> None:
    """For a new user. `scripts/try_agent_person.py` uses it too."""
    plan = await create_plan(db, user_id, data.plan, actor=actor)
    # The plan was followed from its first workout on.
    await activate(db, plan.id, min(session.started_at for session in data.sessions))

    sets_of: dict[UUID, list[SetUpsert]] = defaultdict(list)
    for performed in data.sets:
        sets_of[performed.session_id].append(performed)
    for session in data.sessions:  # oldest first
        finished = session.model_copy(
            update={"plan_id": plan.id, "plan_revision_id": plan.current_revision_id}
        )
        # The way a phone does it: the session starts (active), its sets arrive, then it is
        # finished, which is when sync learns the pace and checks for records.
        started = finished.model_copy(
            update={"status": "active", "ended_at": None, "client_updated_at": finished.started_at}
        )
        await _sync_one(db, user_id, now, SyncIn(sessions=[started]))
        # The sets of a brand-new user cannot clash with anything, so one multi-row INSERT per
        # session replaces `sync`'s per-set upsert (each costs a savepoint: ~1000 round trips).
        await db.execute(
            insert(PerformedSet),
            [{**performed.model_dump(), "user_id": user_id} for performed in sets_of[session.id]],
        )
        await _sync_one(db, user_id, now, SyncIn(sessions=[finished]))


async def _sync_one(db: AsyncSession, user_id: UUID, now: datetime, body: SyncIn) -> None:
    result = await sync(db, user_id, body, now)
    if result.rejected:  # cannot happen with our own ids; never ship a half-made demo
        raise RuntimeError(f"demo seeding was rejected: {result.rejected[0].code}")


async def cleanup_expired_demos(db: AsyncSession, now: datetime) -> int:
    """Delete every demo past its expiry, with all it owns. Returns how many were deleted."""
    expired = (
        await db.execute(
            select(User.id, User.email).where(User.is_demo, User.demo_expires_at <= now)
        )
    ).all()
    deleted = 0
    for user_id, email in expired:
        try:
            # A savepoint per demo: one that cannot be deleted must not block the others.
            async with db.begin_nested():
                await hard_delete_user(db, user_id, email)
            deleted += 1
        except Exception as error:
            logger.error("Deleting an expired demo failed: %s", type(error).__name__)
    return deleted


async def run_maintenance(db: AsyncSession, now: datetime) -> None:
    """One round of housekeeping: expired demos, then sessions, sign-in links and what
    agents signed in with, past expiry."""
    removed = await cleanup_expired_demos(db, now)
    await prune_expired(db, now)
    try:
        # A savepoint: someone may connect an agent just as its unused client is deleted. That
        # must not undo the rest of this round.
        async with db.begin_nested():
            await prune_expired_sign_ins(db, now)
    except Exception as error:
        logger.error("Cleaning up agent sign-ins failed: %s", type(error).__name__)
    if removed:
        logger.info("Deleted %d expired demo accounts", removed)


async def maintenance_loop(interval_s: float, clock: Clock, limits: RateLimits) -> None:
    """Sweep the rate limits, run `run_maintenance` and prune what agents did, now and then every
    `interval_s` seconds until cancelled. The sweep comes first, so addresses are forgotten also
    while the database is down, and a round that hangs is given up.

    A failed round is logged by its error type only (messages can carry addresses) and the
    next round tries again.
    """
    while True:
        limits.sweep()
        try:
            async with asyncio.timeout(MAINTENANCE_TIMEOUT_S), system_db() as db:
                await run_maintenance(db, clock())
        except Exception as error:
            logger.error("Demo maintenance failed: %s", type(error).__name__)
        try:
            async with asyncio.timeout(ACTIVITY_TIMEOUT_S):
                await prune_activity(clock())
        except Exception as error:
            logger.error("Cleaning up agent activity failed: %s", type(error).__name__)
        await asyncio.sleep(interval_s)
