"""Progress numbers read from the sets as they were done (spec §9.7).

Only finished sessions and working sets that were not deleted count: warm-ups never reach a
record, a volume or a point (spec §9.4). Everything is read from `performed_sets` by exercise
slug, never from the plan, so an exercise that has left the plan keeps its history.

A "date" is always the user's own calendar day (their time zone setting), taken from when the
session started. Week starts are Mondays in that zone.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise, ExerciseText
from gymtracker.plans import service as plans
from gymtracker.plans.models import Plan
from gymtracker.users.models import UserSettings
from gymtracker.workouts.finish import RecordKind, set_stats
from gymtracker.workouts.models import PerformedSet, WorkoutSession

RECENT_SESSIONS = 10


class Record(BaseModel):
    value: Decimal
    date: date


class Records(BaseModel):
    """The best ever of each kind over the whole series, or None where it does not apply."""

    heaviest: Record | None
    e1rm: Record | None
    volume: Record | None


class Point(BaseModel):
    """One session of the exercise (or one side of it, for a one-sided exercise).

    A field is None when it does not apply: a bodyweight set has no kilograms, a set held for
    time has no reps. `records` lists what this point beat among all the points before it.
    """

    session_id: UUID
    date: date
    side: str | None
    heaviest_kg: Decimal | None
    e1rm_kg: Decimal | None
    volume_kg: Decimal | None
    best_reps: int | None
    best_time_s: int | None
    best_distance_m: int | None
    max_pain: int | None
    records: list[RecordKind]


class SetRow(BaseModel):
    set_index: int
    side: str | None
    weight_kg: Decimal | None
    reps: int | None
    duration_s: int | None
    distance_m: int | None
    pain: int | None
    completed_at: datetime


class SessionSets(BaseModel):
    session_id: UUID
    date: date
    sets: list[SetRow]


class ExerciseSeries(BaseModel):
    """What the sets of one exercise give by themselves; `trend.ExerciseProgress` adds the rest."""

    measure: str
    unilateral: bool
    points: list[Point]  # oldest first
    records: Records
    sessions: list[SessionSets]  # oldest first, the sets behind the points


class TrainedExercise(BaseModel):
    """An exercise the user has done, with its newest point (the Progress screen's list)."""

    slug: str
    name: str | None  # None when the library row is gone (a deleted custom exercise)
    measure: str
    latest: Point


class WeekCount(BaseModel):
    week_start: date  # a Monday
    done: int  # finished sessions that started in this week
    planned: int  # workouts the active plan asks for per week


class RecentSession(BaseModel):
    id: UUID
    date: date
    workout_name: str
    duration_s: int | None  # None if the session has no end time


class Overview(BaseModel):
    # Oldest first, from the week of the first finished workout to the current one.
    weeks: list[WeekCount]
    recent_sessions: list[RecentSession]  # newest first


async def user_timezone(db: AsyncSession) -> ZoneInfo:
    """The signed-in user's time zone (row-level security leaves only their settings row)."""
    return ZoneInfo(await db.scalar(select(UserSettings.timezone)) or "UTC")


async def find_exercise(db: AsyncSession, slug: str) -> Exercise | None:
    """A shared exercise or the caller's own; someone else's custom exercise is absent."""
    return await db.scalar(select(Exercise).where(Exercise.slug == slug))


def _day_start(day: date, zone: ZoneInfo) -> datetime:
    """The first instant of a calendar day in the user's zone."""
    return datetime.combine(day, time.min, tzinfo=zone).astimezone(UTC)


# --- Per exercise -------------------------------------------------------------------------


@dataclass
class _Row:
    """A working set with the session it was done in."""

    session_id: UUID
    day: date
    performed: PerformedSet


async def _working_sets(db: AsyncSession, slug: str, zone: ZoneInfo) -> list[_Row]:
    """All the exercise's working sets in finished sessions, oldest first. One query."""
    query = (
        select(PerformedSet, WorkoutSession.started_at)
        .join(WorkoutSession, WorkoutSession.id == PerformedSet.session_id)
        .where(
            PerformedSet.exercise_slug == slug,
            PerformedSet.kind == "working",
            PerformedSet.deleted.is_(False),
            WorkoutSession.status == "finished",
        )
        .order_by(WorkoutSession.started_at, WorkoutSession.id, PerformedSet.set_index)
    )
    rows = await db.execute(query)
    return [
        _Row(performed.session_id, started.astimezone(zone).date(), performed)
        for performed, started in rows
    ]


def _present(values: list[int | None]) -> int | None:
    """The best of the numbers that were logged; None if none was, and 0 counts as none."""
    return max((v for v in values if v), default=None)


def _point(rows: list[_Row], side: str | None) -> Point:
    """Boil the sets of one session (and side) down to one point."""
    stats = set_stats((r.performed.weight_kg, r.performed.reps) for r in rows)
    weighted = stats.top_kg is not None  # weight 0 or none: a bodyweight set, no kilograms
    return Point(
        session_id=rows[0].session_id,
        date=rows[0].day,
        side=side,
        heaviest_kg=stats.top_kg,
        e1rm_kg=stats.best_e1rm,
        volume_kg=stats.volume_kg if weighted else None,
        best_reps=_present([r.performed.reps for r in rows]),
        best_time_s=_present([r.performed.duration_s for r in rows]),
        best_distance_m=_present([r.performed.distance_m for r in rows]),
        max_pain=max(
            (r.performed.pain for r in rows if r.performed.pain is not None), default=None
        ),
        records=[],
    )


def _mark_records(points: list[Point], unilateral: bool) -> Records:
    """Flag each point with what it beat among the earlier points, and find the best ever.

    A one-sided exercise is compared per side (left against left), so each side has its own
    records (spec §9.7). The first point of a side has nothing to beat, so it is no record (as
    in the session summary). `Records` is the overall best across both sides; ties keep the
    earlier date.
    """
    best: dict[RecordKind, Record] = {}  # overall
    best_by_side: dict[tuple[str | None, RecordKind], Decimal] = {}
    for point in points:
        values: dict[RecordKind, Decimal | None] = {
            "heaviest": point.heaviest_kg,
            "e1rm": point.e1rm_kg,
            "volume": point.volume_kg,
        }
        for kind, value in values.items():
            if value is None or value <= 0:
                continue
            side_key = (point.side if unilateral else None, kind)
            if side_key in best_by_side and value > best_by_side[side_key]:
                point.records.append(kind)
            best_by_side[side_key] = max(value, best_by_side.get(side_key, value))
            if kind not in best or value > best[kind].value:
                best[kind] = Record(value=value, date=point.date)
    return Records(heaviest=best.get("heaviest"), e1rm=best.get("e1rm"), volume=best.get("volume"))


def infer_measure(
    sets: Iterable[tuple[str | None, Decimal | None, int | None, int | None, int | None]],
) -> tuple[str, bool]:
    """What the stored sets say about an exercise whose library row is gone: how it was
    measured, and whether it was done one side at a time. A set is given as
    (side, kg, reps, seconds, meters)."""
    done = list(sets)
    unilateral = any(side is not None for side, *_ in done)
    if any(kg and reps for _, kg, reps, _, _ in done):
        return "weight_reps", unilateral
    if any(seconds for *_, seconds, _ in done):
        return "time", unilateral
    if any(meters for *_, meters in done):
        return "distance", unilateral
    return "reps", unilateral


async def has_own_sets(db: AsyncSession, slug: str) -> bool:
    """Whether the caller ever logged a set for this slug (row-level security: only theirs)."""
    found = await db.scalar(
        select(PerformedSet.id).where(PerformedSet.exercise_slug == slug).limit(1)
    )
    return found is not None


async def exercise_progress(
    db: AsyncSession, slug: str, exercise: Exercise | None, first: date | None, last: date | None
) -> ExerciseSeries:
    """The series of one exercise. `exercise` is None when its library row is gone (a deleted
    custom exercise): the history is still served, with measure and sides inferred from the sets.

    Records and flags are worked out over the whole history; `first` and `last` (inclusive days
    in the user's zone) only cut which points and sessions are returned, so a record always
    means an all-time record.
    """
    zone = await user_timezone(db)
    rows = await _working_sets(db, slug, zone)
    if exercise is not None:
        measure, unilateral = exercise.measure, exercise.is_unilateral
    else:
        measure, unilateral = infer_measure(
            (s.side, s.weight_kg, s.reps, s.duration_s, s.distance_m)
            for s in (row.performed for row in rows)
        )

    # Group in the order the rows came: oldest session first. A one-sided exercise gets one
    # point per side, so left and right can be compared; the rest one point per session.
    groups: dict[tuple[UUID, str | None], list[_Row]] = {}
    sessions: dict[UUID, SessionSets] = {}
    for row in rows:
        side = row.performed.side if unilateral else None
        groups.setdefault((row.session_id, side), []).append(row)
        entry = sessions.setdefault(
            row.session_id, SessionSets(session_id=row.session_id, date=row.day, sets=[])
        )
        entry.sets.append(SetRow.model_validate(row.performed, from_attributes=True))

    points = [_point(group, side) for (_, side), group in groups.items()]
    records = _mark_records(points, unilateral)

    def in_range(day: date) -> bool:
        return (first is None or day >= first) and (last is None or day <= last)

    return ExerciseSeries(
        measure=measure,
        unilateral=unilateral,
        points=[p for p in points if in_range(p.date)],
        records=records,
        sessions=[s for s in sessions.values() if in_range(s.date)],
    )


# --- Trained exercises -------------------------------------------------------------------


async def exercise_names(db: AsyncSession, ids: list[UUID]) -> dict[UUID, str]:
    """Exercise names in the user's language, falling back to English. One query."""
    lang = await db.scalar(select(UserSettings.locale)) or "en"
    rows = await db.execute(
        select(ExerciseText.exercise_id, ExerciseText.lang, ExerciseText.name).where(
            ExerciseText.exercise_id.in_(ids),
            ExerciseText.lang.in_([lang, "en"]),
        )
    )
    names: dict[UUID, str] = {}
    for exercise_id, row_lang, name in rows:
        if row_lang == lang or exercise_id not in names:
            names[exercise_id] = name
    return names


async def trained_exercises(db: AsyncSession) -> list[TrainedExercise]:
    """Every exercise with a working set in a finished session, most recently trained first.

    One series is built per exercise (the same code as `exercise_progress`), so the latest
    value here always matches the exercise's own chart. Fine for the few dozen exercises a
    person trains; stage 4's dashboard can replace it with a single aggregate query.
    """
    last_done = func.max(WorkoutSession.started_at)
    slugs = (
        await db.scalars(
            select(PerformedSet.exercise_slug)
            .join(WorkoutSession, WorkoutSession.id == PerformedSet.session_id)
            .where(
                PerformedSet.kind == "working",
                PerformedSet.deleted.is_(False),
                WorkoutSession.status == "finished",
            )
            .group_by(PerformedSet.exercise_slug)
            .order_by(last_done.desc(), PerformedSet.exercise_slug)
        )
    ).all()
    # Shared exercises and the caller's own; a deleted custom exercise is simply absent.
    found = {e.slug: e for e in await db.scalars(select(Exercise).where(Exercise.slug.in_(slugs)))}
    names = await exercise_names(db, [e.id for e in found.values()]) if found else {}
    trained: list[TrainedExercise] = []
    for slug in slugs:
        exercise = found.get(slug)
        series = await exercise_progress(db, slug, exercise, None, None)
        if not series.points:
            continue
        trained.append(
            TrainedExercise(
                slug=slug,
                name=names.get(exercise.id) if exercise else None,
                measure=series.measure,
                latest=series.points[-1],
            )
        )
    return trained


# --- Overview -----------------------------------------------------------------------------


async def _planned_per_week(db: AsyncSession) -> int:
    """Workouts the active plan asks for each week: those with a weekday, or for a rotation
    every workout. No active plan: nothing is planned."""
    plan = await db.scalar(select(Plan).where(Plan.is_active))
    if plan is None:
        return 0
    doc = plans.document_of(await plans.current_revision(db, plan))
    if doc.schedule == "weekdays":
        return sum(1 for workout in doc.workouts if workout.weekday is not None)
    return len(doc.workouts)


async def overview(db: AsyncSession, now: datetime, weeks: int) -> Overview:
    """Done against planned per week. `planned` uses the user's *current* active plan for every
    week, past ones included: plan changes are not replayed back in time.

    Weeks before the user's first finished workout are left out (a new account has not missed
    them); a week without a workout after it is kept, with 0 done."""
    zone = await user_timezone(db)
    today = now.astimezone(zone).date()
    this_monday = today - timedelta(days=today.weekday())  # weekday(): 0 is Monday
    first_monday = this_monday
    first_started = await db.scalar(
        select(func.min(WorkoutSession.started_at)).where(WorkoutSession.status == "finished")
    )
    if first_started is not None:
        first_day = first_started.astimezone(zone).date()
        first_monday = min(this_monday, first_day - timedelta(days=first_day.weekday()))
    window = [this_monday - timedelta(weeks=n) for n in reversed(range(weeks))]
    week_starts = [monday for monday in window if monday >= first_monday]
    done = dict.fromkeys(week_starts, 0)

    # One query for every finished session in the window; the weeks are counted in Python so
    # the user's zone (and its daylight-saving changes) decides which week a session is in.
    started = await db.scalars(
        select(WorkoutSession.started_at).where(
            WorkoutSession.status == "finished",
            WorkoutSession.started_at >= _day_start(week_starts[0], zone),
        )
    )
    for moment in started:
        day = moment.astimezone(zone).date()
        monday = day - timedelta(days=day.weekday())
        if monday in done:  # a session in the future (clock skew) is left out
            done[monday] += 1

    planned = await _planned_per_week(db)
    recent = await db.scalars(
        select(WorkoutSession)
        .where(WorkoutSession.status == "finished")
        .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
        .limit(RECENT_SESSIONS)
    )
    return Overview(
        weeks=[WeekCount(week_start=w, done=done[w], planned=planned) for w in week_starts],
        recent_sessions=[
            RecentSession(
                id=s.id,
                date=s.started_at.astimezone(zone).date(),
                workout_name=s.workout_name,
                duration_s=(
                    round((s.ended_at - s.started_at).total_seconds()) if s.ended_at else None
                ),
            )
            for s in recent
        ],
    )
