"""The caller's whole training log, read once: every Progress view is worked out from it.

The number of queries does not grow with the number of lifts or sessions. The working sets come
from `load_facts`; nothing is stored.
"""

from dataclasses import dataclass
from datetime import date, datetime
from itertools import groupby
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import column, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise
from gymtracker.plans import service as plans
from gymtracker.plans.document import PlanDocument
from gymtracker.progress.bests import LoggedFact
from gymtracker.progress.facts import load_facts, logged_by_lift, records_of
from gymtracker.progress.held import Held, held_lifts
from gymtracker.progress.periods import Period
from gymtracker.progress.plates import Units
from gymtracker.progress.queries import exercise_names, infer_measure
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import PerformedSet, WorkoutSession


@dataclass(frozen=True)
class LoggedSession:
    """A finished workout. `sets` is empty if it had no working set: it is in the log, but
    whoever counts workouts counts only those with a set, as Today does."""

    index: int  # among the finished sessions, oldest first, from 0
    id: UUID
    day: date  # the day it started, in the user's time zone
    weekday: int  # 0 is Monday
    workout_id: str
    workout_name: str
    duration_s: int | None  # None if the session has no end time
    predicted_s: int | None
    times_known: bool  # False: told to an agent, so its set times are made up
    sets: list[LoggedFact]


@dataclass(frozen=True)
class Lift:
    """An exercise with a working set in the log, and what its library row says about it."""

    slug: str
    name: str | None  # None when the library row is gone (a deleted custom exercise)
    equipment: str  # "" without a row: it gets the plates of "other", as on Today
    primary: list[str]
    secondary: list[str]
    measure: str
    pattern: str
    unilateral: bool


@dataclass(frozen=True)
class LoggedSection:
    """How long one section of a finished workout took (`load_section_times`)."""

    name: str | None  # as in the workout's own snapshot
    seconds: float


@dataclass(frozen=True)
class TrainingLog:
    sessions: list[LoggedSession]  # oldest first
    lifts: dict[str, Lift]  # by slug
    records: set[str]  # ids of the personal-best sets, over the whole history
    units: Units
    today: date
    held: dict[str, Held]  # the lifts held today (`held.py`)

    def within(self, p: Period) -> list[LoggedSession]:
        """The sessions of the period, both ends included. "All" (no first day) is every
        session, also one dated after today by a clock that runs ahead."""
        if p.first is None:
            return self.sessions
        return [session for session in self.sessions if p.first <= session.day <= p.last]


def duration_s(started_at: datetime, ended_at: datetime | None) -> int | None:
    return round((ended_at - started_at).total_seconds()) if ended_at else None


async def _sessions(
    db: AsyncSession, zone: ZoneInfo, facts: list[LoggedFact]
) -> list[LoggedSession]:
    sets = {key: list(group) for key, group in groupby(facts, key=lambda f: f.session_id)}
    rows = await db.execute(
        select(
            WorkoutSession.id,
            WorkoutSession.started_at,
            WorkoutSession.ended_at,
            WorkoutSession.workout_id,
            WorkoutSession.workout_name,
            WorkoutSession.predicted_s,
            WorkoutSession.times_known,
        )
        .where(WorkoutSession.status == "finished")
        .order_by(WorkoutSession.started_at, WorkoutSession.id)
    )
    sessions = []
    for index, row in enumerate(rows):
        day = row.started_at.astimezone(zone).date()
        sessions.append(
            LoggedSession(
                index=index,
                id=row.id,
                day=day,
                weekday=day.weekday(),
                workout_id=row.workout_id,
                workout_name=row.workout_name,
                duration_s=duration_s(row.started_at, row.ended_at),
                predicted_s=row.predicted_s,
                times_known=row.times_known,
                sets=sets.get(row.id, []),
            )
        )
    return sessions


async def _lifts(db: AsyncSession, facts: list[LoggedFact]) -> dict[str, Lift]:
    logged = logged_by_lift(facts)
    result = await db.execute(
        select(
            Exercise.id,
            Exercise.slug,
            Exercise.equipment,
            Exercise.primary_muscles,
            Exercise.secondary_muscles,
            Exercise.measure,
            Exercise.pattern,
            Exercise.is_unilateral,
        ).where(Exercise.slug.in_(logged))
    )
    rows = {row.slug: row for row in result}
    names = await exercise_names(db, [row.id for row in rows.values()]) if rows else {}

    lifts = {}
    for slug, sets in logged.items():
        if row := rows.get(slug):
            lifts[slug] = Lift(
                slug=slug,
                name=names.get(row.id),
                equipment=row.equipment,
                primary=row.primary_muscles,
                secondary=row.secondary_muscles,
                measure=row.measure,
                pattern=row.pattern,
                unilateral=row.is_unilateral,
            )
        else:  # a deleted custom exercise: its sets are all that is left of it
            measure, unilateral = infer_measure(
                (f.side, f.kg, f.reps, f.seconds, f.meters) for f in (x.fact for x in sets)
            )
            lifts[slug] = Lift(
                slug=slug,
                name=None,
                equipment="",
                primary=[],
                secondary=[],
                measure=measure,
                pattern="",
                unilateral=unilateral,
            )
    return lifts


async def _followed_plan(db: AsyncSession) -> PlanDocument | None:
    """The active plan as it is now, None without one (as `today` finds it)."""
    plan = await plans.active_plan(db)
    if plan is None:
        return None
    return plans.document_of(await plans.current_revision(db, plan))


async def load_log(db: AsyncSession, now: datetime, *, with_pain: bool = True) -> TrainingLog:
    """Everything Progress needs about the caller (row-level security: only theirs). `with_pain`
    is that of `load_facts`: without it no lift is held for pain either."""
    settings = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    zone = ZoneInfo(settings.timezone)
    facts = await load_facts(db, zone, with_pain=with_pain)
    today = now.astimezone(zone).date()
    return TrainingLog(
        sessions=await _sessions(db, zone, facts),
        lifts=await _lifts(db, facts),
        records=records_of(facts),
        units="lb" if settings.units == "lb" else "kg",
        today=today,
        held=held_lifts(await _followed_plan(db), facts, today),
    )


async def load_section_times(db: AsyncSession) -> dict[UUID, list[LoggedSection]]:
    """Per finished session, the time from the first start to the last end in each section.

    Unlike the log it reads warm-ups too, as a section starts with them. Two queries, however
    long the history; row-level security keeps them to the caller's rows.
    """
    finished = WorkoutSession.status == "finished"
    # Only each section's id and name come out of the snapshot: a whole history of them is big.
    section = func.jsonb_array_elements(WorkoutSession.snapshot["sections"]).table_valued(
        column("value", JSONB), joins_implicitly=True
    )
    named = await db.execute(
        select(
            WorkoutSession.id,
            section.c.value["id"].astext.label("section_id"),
            section.c.value["name"].astext.label("name"),
        ).where(finished)
    )
    names = {(row.id, row.section_id): row.name for row in named}
    spans = await db.execute(
        select(
            PerformedSet.session_id,
            PerformedSet.section_id,
            func.min(PerformedSet.started_at).label("first"),
            func.max(PerformedSet.completed_at).label("last"),
        )
        .join(WorkoutSession, WorkoutSession.id == PerformedSet.session_id)
        .where(finished, PerformedSet.deleted.is_(False), PerformedSet.section_id.is_not(None))
        .group_by(PerformedSet.session_id, PerformedSet.section_id)
    )
    found: dict[UUID, list[LoggedSection]] = {}
    for row in spans:
        found.setdefault(row.session_id, []).append(
            LoggedSection(
                name=names.get((row.session_id, row.section_id)) or None,
                seconds=(row.last - row.first).total_seconds(),
            )
        )
    return found
