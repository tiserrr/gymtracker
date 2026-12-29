"""What to train today, from the active plan (spec §9.2, Review Focus 2).

"Today" is the user's own calendar day: the injectable clock's instant seen in the time zone
from their settings, never the server's. A user in Los Angeles at 22:30 on Monday gets
Monday's workout even though it is already Tuesday in UTC.

A weekday plan offers today's own workout(s), or else the oldest one of this week that still
waits (`training.week`, spec redesign §3). A rotation, or a plan with no weekdays at all, offers
the workout after the last finished one of this plan, or the first if there is none yet.
"""

from datetime import UTC, date, datetime, time, timedelta
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.plans import service as plans
from gymtracker.plans.changes import unseen_ids
from gymtracker.plans.document import PlanDocument, Workout
from gymtracker.plans.prediction import predict_plan
from gymtracker.training.week import Planned, State, week
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import WorkoutSession

OPEN: tuple[State, date | None] = ("open", None)  # a rotation has no days to wait for


class TodayWorkout(BaseModel):
    workout_id: str
    name: str
    predicted_s: int
    reason: Literal["weekday", "waiting", "next_in_rotation"]


class WeekWorkout(BaseModel):
    workout_id: str
    name: str
    weekday: int | None
    predicted_s: int
    state: State
    done_on: date | None


class NextWorkout(BaseModel):
    workout_id: str
    date: date | None


class RotatedFrom(BaseModel):
    """The latest finished session of the plan, which a rotation goes on from."""

    session_id: UUID
    started_at: datetime


class Today(BaseModel):
    plan_id: UUID | None
    workouts: list[TodayWorkout]
    week: list[WeekWorkout]  # every workout of the plan, with where it stands this week
    next: NextWorkout | None  # None for a rotation, which has no dates
    done_this_week: int  # finished sessions of any plan since Monday
    # Which sessions this answer knows of, so that the phone adds only those it does not. The
    # phone orders its own against `rotated_from` as `_last_finished` does.
    done_sessions: list[UUID]  # those of `done_this_week`, oldest first
    rotated_from: RotatedFrom | None  # maybe of an earlier week; None without a rotation
    active_session_id: UUID | None  # a session still going on, to offer resuming it
    # What agents changed in this plan and the person has not looked at yet, the newest first.
    unseen_agent_changes: list[UUID]


async def _last_finished(db: AsyncSession, plan_id: UUID) -> tuple[RotatedFrom, str] | None:
    """The plan's latest finished session and its workout; the higher id of two at once."""
    row = (
        await db.execute(
            select(WorkoutSession.id, WorkoutSession.started_at, WorkoutSession.workout_id)
            .where(WorkoutSession.plan_id == plan_id, WorkoutSession.status == "finished")
            .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    return RotatedFrom(session_id=row.id, started_at=row.started_at), row.workout_id


def _next_in_rotation(doc: PlanDocument, last_done: str | None) -> Workout:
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
    timezone = ZoneInfo(await db.scalar(select(UserSettings.timezone)) or "UTC")
    today_local = now.astimezone(timezone).date()
    monday = today_local - timedelta(days=today_local.weekday())  # 0 = Monday, like the plan's
    # One query: this week's finished sessions, Monday 00:00 to next Monday 00:00 in the user's
    # zone (a clock change makes that week 167 or 169 hours, which is why it is not a timedelta).
    sessions = (
        await db.execute(
            select(
                WorkoutSession.id,
                WorkoutSession.plan_id,
                WorkoutSession.workout_id,
                WorkoutSession.started_at,
            )
            .where(
                WorkoutSession.status == "finished",
                WorkoutSession.started_at >= local_midnight(monday, timezone),
                WorkoutSession.started_at < local_midnight(monday + timedelta(days=7), timezone),
            )
            .order_by(WorkoutSession.started_at, WorkoutSession.id)
        )
    ).all()
    done_sessions = [row.id for row in sessions]

    plan = await plans.active_plan(db)
    if plan is None:
        return Today(
            plan_id=None,
            workouts=[],
            week=[],
            next=None,
            done_this_week=len(done_sessions),
            done_sessions=done_sessions,
            rotated_from=None,
            active_session_id=active_session_id,
            unseen_agent_changes=[],
        )
    doc = plans.document_of(await plans.current_revision(db, plan))
    predicted = (await predict_plan(db, doc)).workouts
    by_id = {w.id: w for w in doc.workouts}

    chosen: list[tuple[Workout, Literal["weekday", "waiting", "next_in_rotation"]]] = []
    states: dict[str, tuple[State, date | None]] = {}
    following: NextWorkout | None = None
    rotated_from: RotatedFrom | None = None
    # The plan's `schedule` decides rotation; a weekdays plan without any day falls back to
    # rotation too (spec §3 rule 6).
    if doc.schedule == "weekdays" and any(w.weekday is not None for w in doc.workouts):
        done: dict[str, date] = {}  # sessions are in time order, so the latest day wins
        for _, plan_id, workout_id, started_at in sessions:
            if plan_id == plan.id:
                done[workout_id] = started_at.astimezone(timezone).date()
        followed_from = plan.followed_since and plan.followed_since.astimezone(timezone).date()
        result = week(
            [Planned(w.id, w.weekday) for w in doc.workouts], done, today_local, followed_from
        )
        states = {d.id: (d.state, d.done_on) for d in result.days}
        for workout_id in result.offered:
            own = states[workout_id][0] == "today"
            chosen.append((by_id[workout_id], "weekday" if own else "waiting"))
        if result.next:
            following = NextWorkout(workout_id=result.next[0], date=result.next[1])
    elif doc.workouts:
        rotated_from, last_done = await _last_finished(db, plan.id) or (None, None)
        chosen = [(_next_in_rotation(doc, last_done), "next_in_rotation")]

    return Today(
        plan_id=plan.id,
        workouts=[
            TodayWorkout(
                workout_id=w.id, name=w.name, predicted_s=predicted[w.id].total_s, reason=reason
            )
            for w, reason in chosen
        ],
        week=[
            WeekWorkout(
                workout_id=w.id,
                name=w.name,
                weekday=w.weekday,
                predicted_s=predicted[w.id].total_s,
                state=states.get(w.id, OPEN)[0],
                done_on=states.get(w.id, OPEN)[1],
            )
            for w in doc.workouts
        ],
        next=following,
        done_this_week=len(done_sessions),
        done_sessions=done_sessions,
        rotated_from=rotated_from,
        active_session_id=active_session_id,
        unseen_agent_changes=(await unseen_ids(db, [plan.id])).get(plan.id, []),
    )


def local_midnight(day: date, timezone: ZoneInfo) -> datetime:
    """The start of this calendar day in the user's zone, as an instant."""
    return datetime.combine(day, time(), tzinfo=timezone).astimezone(UTC)
