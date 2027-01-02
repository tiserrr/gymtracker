"""Somebody who has trained here for twelve weeks and never told us about themselves.

Only for the throwaway copy of `make try-agent` (docs/agents/manual-tests.md), to try how an agent
begins with them. The plan and the workouts are those of the demo, all invented, with two things a
coach should notice: one exercise is stuck, and the last Fridays were missed. No pain scores, as
this person never agreed to keep them.
"""

import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

from gymtracker.config import get_settings
from gymtracker.db.engine import dispose_engine, init_engine, set_current_user, system_db
from gymtracker.demo.generator import DemoData, build_demo_history
from gymtracker.demo.service import store_history
from gymtracker.plans.service import YOU
from gymtracker.users.models import UserSettings
from gymtracker.users.service import create_user

EMAIL = "trained@example.org"
STUCK = "dumbbell_shoulder_press"
STUCK_KG = Decimal(14)
STUCK_REPS = (12, 10, 9)  # by set; the plan asks for 12 to 15
STUCK_FOR = timedelta(weeks=7)
FRIDAY = 4
MISSED_FOR = timedelta(weeks=5)


def with_something_to_notice(data: DemoData, today: date) -> DemoData:
    missed = {
        session.id
        for session in data.sessions
        if session.started_at.weekday() == FRIDAY and session.started_at.date() > today - MISSED_FOR
    }
    sets = []
    for done in data.sets:
        if done.session_id in missed:
            continue
        changed: dict[str, object] = {"pain": None}
        if (
            done.exercise_slug == STUCK
            and done.kind == "working"
            and done.started_at.date() > today - STUCK_FOR
        ):
            changed |= {"weight_kg": STUCK_KG, "reps": STUCK_REPS[min(done.set_index, 2)]}
        sets.append(done.model_copy(update=changed))
    sessions = [session for session in data.sessions if session.id not in missed]
    plan = data.plan.model_copy(update={"name": "Full body, three days"})
    return DemoData(plan=plan, sessions=sessions, sets=sets)


def zone_here() -> str:
    """This computer's time zone, as the app would take it from the browser."""
    _, found, name = str(Path("/etc/localtime").resolve()).partition("zoneinfo/")
    return name if found else "UTC"


async def main() -> None:
    settings = get_settings()
    if settings.environment != "dev":
        raise SystemExit("Only for a throwaway copy on your own computer.")
    init_engine(settings.database_url)
    now, zone = datetime.now(UTC), zone_here()
    today = now.astimezone(ZoneInfo(zone)).date()
    try:
        async with system_db() as db:
            user = await create_user(db, email=EMAIL, provider="email", subject=EMAIL)
            user.terms_accepted_at = now
            await db.flush()
            await set_current_user(db, user.id)
            (await db.get_one(UserSettings, user.id)).timezone = zone
            data = with_something_to_notice(build_demo_history(today=today, owner=user.id), today)
            await store_history(db, user.id, data, now, actor=YOU)
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(main())
