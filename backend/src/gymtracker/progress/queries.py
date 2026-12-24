"""One lift's numbers read from the sets as they were done (spec §9.7).

The sets are the training log's: only finished sessions and working sets that were not deleted,
so warm-ups never reach a record, a volume or a point (spec §9.4). A lift is known by its
exercise slug, never from the plan, so one that has left the plan keeps its history.

A "date" is always the user's own calendar day (their time zone setting), taken from when the
session started.
"""

from collections.abc import Iterable, Sequence
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise, ExerciseText
from gymtracker.progress.bests import LoggedFact
from gymtracker.progress.facts import highest_pain, session_figures, sessions_of
from gymtracker.users.models import UserSettings
from gymtracker.workouts.finish import RecordKind, set_stats
from gymtracker.workouts.models import PerformedSet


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
    record: bool  # a set of this session is a personal best (`progress/bests.py`)
    # The figures that measure the lift (`facts.SessionFigures`), so no screen works them out.
    e1rm_kg: Decimal | None
    heaviest_kg: Decimal | None
    best: bool
    sets: list[SetRow]


class ExerciseSeries(BaseModel):
    """What the sets of one exercise give by themselves; `trend.ExerciseProgress` adds the rest."""

    measure: str
    unilateral: bool
    points: list[Point]  # oldest first
    records: Records
    sessions: list[SessionSets]  # oldest first, the sets behind the points


async def find_exercise(db: AsyncSession, slug: str) -> Exercise | None:
    """A shared exercise or the caller's own; someone else's custom exercise is absent."""
    return await db.scalar(select(Exercise).where(Exercise.slug == slug))


def _present(values: list[int | None]) -> int | None:
    """The best of the numbers that were logged; None if none was, and 0 counts as none."""
    return max((v for v in values if v), default=None)


def _point(sets: list[LoggedFact], side: str | None) -> Point:
    """Boil the sets of one session (and side) down to one point."""
    stats = set_stats((x.fact.kg, x.fact.reps) for x in sets)
    weighted = stats.top_kg is not None  # weight 0 or none: a bodyweight set, no kilograms
    return Point(
        session_id=sets[0].session_id,
        date=sets[0].day,
        side=side,
        heaviest_kg=stats.top_kg,
        e1rm_kg=stats.best_e1rm,
        volume_kg=stats.volume_kg if weighted else None,
        best_reps=_present([x.fact.reps for x in sets]),
        best_time_s=_present([x.fact.seconds for x in sets]),
        best_distance_m=_present([x.fact.meters for x in sets]),
        max_pain=highest_pain(x.pain for x in sets),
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


def _set_row(logged: LoggedFact) -> SetRow:
    fact = logged.fact
    return SetRow(
        set_index=logged.set_index,
        side=fact.side,
        weight_kg=fact.kg,
        reps=fact.reps,
        duration_s=fact.seconds,
        distance_m=fact.meters,
        pain=logged.pain,
        completed_at=logged.completed_at,
    )


def exercise_series(
    logged: Sequence[LoggedFact],
    exercise: Exercise | None,
    personal_bests: set[str],
    first: date | None,
    last: date | None,
) -> ExerciseSeries:
    """The series of one exercise from its sets in the log, oldest session first. `exercise` is
    None when its library row is gone (a deleted custom exercise): the history is still served,
    with measure and sides inferred from the sets. `personal_bests` are the log's record ids.

    Records and flags are worked out over the whole history; `first` and `last` (inclusive days
    in the user's zone) only cut which points and sessions are returned, so a record always
    means an all-time record.
    """
    if exercise is not None:
        measure, unilateral = exercise.measure, exercise.is_unilateral
    else:
        measure, unilateral = infer_measure(
            (f.side, f.kg, f.reps, f.seconds, f.meters) for f in (x.fact for x in logged)
        )

    # A one-sided exercise gets one point per side, so left and right can be compared; the
    # rest one point per session. The sets are listed by their position in the workout.
    groups: dict[tuple[UUID, str | None], list[LoggedFact]] = {}
    sessions: list[SessionSets] = []
    figures = session_figures(logged, personal_bests)
    for lift_session in sessions_of(logged):
        in_order = sorted(lift_session, key=lambda x: x.set_index)
        for x in in_order:
            side = x.fact.side if unilateral else None
            groups.setdefault((x.session_id, side), []).append(x)
        sessions.append(
            SessionSets(
                session_id=in_order[0].session_id,
                date=in_order[0].day,
                record=any(x.fact.id in personal_bests for x in in_order),
                **figures[in_order[0].session_id]._asdict(),
                sets=[_set_row(x) for x in in_order],
            )
        )

    points = [_point(group, side) for (_, side), group in groups.items()]
    records = _mark_records(points, unilateral)

    def in_range(day: date) -> bool:
        return (first is None or day >= first) and (last is None or day <= last)

    return ExerciseSeries(
        measure=measure,
        unilateral=unilateral,
        points=[p for p in points if in_range(p.date)],
        records=records,
        sessions=[s for s in sessions if in_range(s.date)],
    )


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
