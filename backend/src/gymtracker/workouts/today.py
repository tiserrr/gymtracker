"""What to train today, from the active plan (spec §9.2, Review Focus 2).

"Today" is the user's own calendar day: the injectable clock's instant seen in the time zone
from their settings, never the server's. A user in Los Angeles at 22:30 on Monday gets
Monday's workout even though it is already Tuesday in UTC.

A weekday plan offers the workout(s) of that weekday (none on a rest day). A rotation offers
the workout after the last finished one of this plan, or the first if there is none yet.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.plans import service as plans
from gymtracker.plans.document import PlanDocument, Workout
from gymtracker.plans.models import Plan
from gymtracker.plans.prediction import predict_plan
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import WorkoutSession


class TodayWorkout(BaseModel):
    workout_id: str
    name: str
    predicted_s: int
    reason: Literal["weekday", "next_in_rotation"]


class Today(BaseModel):
    plan_id: UUID | None
    workouts: list[TodayWorkout]
    active_session_id: UUID | None  # a session still going on, to offer resuming it


async def _next_in_rotation(db: AsyncSession, plan_id: UUID, doc: PlanDocument) -> Workout:
    last_done = await db.scalar(
        select(WorkoutSession.workout_id)
        .where(WorkoutSession.plan_id == plan_id, WorkoutSession.status == "finished")
        .order_by(WorkoutSession.started_at.desc())
        .limit(1)
    )
    ids = [w.id for w in doc.workouts]
    if last_done not in ids:  # nothing done yet, or that workout has left the plan
        return doc.workouts[0]
    return doc.workouts[(ids.index(last_done) + 1) % len(ids)]


async def today(db: AsyncSession, now: datetime) -> Today:
    active_session_id = await db.scalar(
        select(WorkoutSession.id)
        .where(WorkoutSession.status == "active")
        .order_by(WorkoutSession.started_at.desc())
        .limit(1)
    )
    plan = await db.scalar(select(Plan).where(Plan.is_active))  # archiving deactivates
    if plan is None:
        return Today(plan_id=None, workouts=[], active_session_id=active_session_id)
    doc = plans.document_of(await plans.current_revision(db, plan))

    chosen: list[tuple[Workout, Literal["weekday", "next_in_rotation"]]] = []
    if doc.schedule == "weekdays":
        timezone = await db.scalar(select(UserSettings.timezone)) or "UTC"
        # Python's weekday() and the plan's weekday both count 0 = Monday to 6 = Sunday.
        weekday = now.astimezone(ZoneInfo(timezone)).weekday()
        chosen = [(w, "weekday") for w in doc.workouts if w.weekday == weekday]
    elif doc.workouts:
        chosen = [(await _next_in_rotation(db, plan.id, doc), "next_in_rotation")]

    predicted = (await predict_plan(db, doc)).workouts
    return Today(
        plan_id=plan.id,
        workouts=[
            TodayWorkout(
                workout_id=w.id, name=w.name, predicted_s=predicted[w.id].total_s, reason=reason
            )
            for w, reason in chosen
        ],
        active_session_id=active_session_id,
    )
