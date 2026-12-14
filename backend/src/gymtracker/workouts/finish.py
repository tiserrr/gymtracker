"""Finishing a session: what changed since last time, and how long each exercise really took.

`summarize` only reads, so the summary can be asked for again at any time. `finish_session`
also learns the user's pace; sync calls it when a finished session is written, and the
session's `pace_learned` flag makes sure each session teaches only once.

Pace: for each exercise the time from the first set's start to the last set's end (warm-ups
included) is compared with the prediction for the same stretch (its work, the rest between its
sets and its warm-ups; not the setup before it), counting only the working sets actually done.
The ratio actual / predicted is kept per user and exercise, last 10 only, and
`correction_factor` turns them into the factor that predictions apply to that same stretch once
there are at least 3 (spec §9.6, ruling R16).
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.errors import ApiError
from gymtracker.plans.document import ExerciseItem, Workout
from gymtracker.training.e1rm import epley
from gymtracker.training.prediction import PredictionSettings, correction_factor, predict_item
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import PerformedSet, TimeCorrection, WorkoutSession

RecordKind = Literal["heaviest", "e1rm", "volume"]
RATIO_RANGE = (Decimal("0.1"), Decimal(10))  # an outlier (a set left open overnight) stays sane
RATIO_PLACES = Decimal("0.001")


class ComparedToLast(BaseModel):
    kg_delta_top: Decimal | None  # today's heaviest working set minus last time's
    reps_delta_total: int  # today's working reps minus last time's


class ItemSummary(BaseModel):
    exercise_slug: str
    records: list[RecordKind]
    compared_to_last: ComparedToLast | None  # None: first time, or no working sets today


class SessionSummary(BaseModel):
    duration_s: int
    predicted_s: int | None
    items: list[ItemSummary]


# --- Prediction inputs --------------------------------------------------------------------


def prediction_settings(row: UserSettings | None) -> PredictionSettings:
    """The user's seconds per rep and setup time (the defaults if there is no settings row)."""
    if row is None:
        return PredictionSettings(seconds_per_rep=3.0, setup_s=60)
    return PredictionSettings(
        seconds_per_rep=float(row.default_seconds_per_rep), setup_s=row.default_setup_s
    )


async def load_corrections(db: AsyncSession) -> dict[str, float]:
    """Learned pace factor per exercise slug, only for exercises with enough sessions."""
    rows = await db.execute(select(TimeCorrection.exercise_slug, TimeCorrection.ratios))
    corrections: dict[str, float] = {}
    for slug, ratios in rows:
        factor = correction_factor([float(r) for r in ratios])
        if factor is not None:
            corrections[slug] = factor
    return corrections


# Appends one ratio and keeps the newest 10. Arrays count from 1: with n old ratios the new
# array has n + 1, and the newest 10 start at position n + 1 - 9 (or 1 when there are fewer).
_ADD_RATIO_SQL = text(
    """
    INSERT INTO time_corrections (user_id, exercise_slug, ratios)
    VALUES (:user_id, :slug, ARRAY[CAST(:ratio AS numeric)])
    ON CONFLICT (user_id, exercise_slug) DO UPDATE
    SET ratios = (time_corrections.ratios || EXCLUDED.ratios)
                 [greatest(cardinality(time_corrections.ratios) - 8, 1):]
    """
)


async def add_time_ratio(db: AsyncSession, user_id: UUID, slug: str, ratio: Decimal) -> None:
    low, high = RATIO_RANGE
    kept = min(high, max(low, ratio)).quantize(RATIO_PLACES)
    await db.execute(_ADD_RATIO_SQL, {"user_id": user_id, "slug": slug, "ratio": kept})


# --- Summary ------------------------------------------------------------------------------


@dataclass(frozen=True)
class SetStats:
    """One session's working sets of one exercise, boiled down."""

    top_kg: Decimal | None
    best_e1rm: Decimal | None
    volume_kg: Decimal
    total_reps: int


def set_stats(sets: Iterable[tuple[Decimal | None, int | None]]) -> SetStats:
    weights: list[Decimal] = []
    estimates: list[Decimal] = []
    volume = Decimal(0)
    reps_total = 0
    for kg, reps in sets:
        reps_total += reps or 0
        if kg is not None and kg > 0:
            weights.append(kg)
            if reps:
                volume += kg * reps
                estimate = epley(kg, reps)
                if estimate is not None:
                    estimates.append(estimate)
    return SetStats(max(weights, default=None), max(estimates, default=None), volume, reps_total)


def _beats(today: Decimal | None, before: Iterable[Decimal | None]) -> bool:
    """A record: strictly more than every earlier value. With nothing earlier, no record."""
    earlier = [value for value in before if value is not None and value > 0]
    return today is not None and today > 0 and bool(earlier) and today > max(earlier)


async def _get_session(db: AsyncSession, session_id: UUID) -> WorkoutSession:
    # populate_existing: sync may just have rewritten the row with a plain INSERT ... ON CONFLICT.
    session = await db.get(WorkoutSession, session_id, populate_existing=True)
    if session is None:  # unknown, or another user's: row-level security hides both alike
        raise ApiError("session_not_found", 404)
    return session


async def _live_sets(db: AsyncSession, session_id: UUID) -> Sequence[PerformedSet]:
    return (
        await db.scalars(
            select(PerformedSet)
            .where(PerformedSet.session_id == session_id, PerformedSet.deleted.is_(False))
            .order_by(PerformedSet.started_at, PerformedSet.set_index)
        )
    ).all()


async def _earlier_working_sets(
    db: AsyncSession, session: WorkoutSession, slugs: list[str]
) -> dict[str, list[tuple[UUID, list[tuple[Decimal | None, int | None]]]]]:
    """Per slug: earlier finished sessions (oldest first) with their working (kg, reps)."""
    rows = await db.execute(
        select(
            PerformedSet.exercise_slug,
            PerformedSet.session_id,
            PerformedSet.weight_kg,
            PerformedSet.reps,
        )
        .join(WorkoutSession, WorkoutSession.id == PerformedSet.session_id)
        .where(
            WorkoutSession.status == "finished",
            WorkoutSession.started_at < session.started_at,
            WorkoutSession.id != session.id,
            PerformedSet.exercise_slug.in_(slugs),
            PerformedSet.kind == "working",
            PerformedSet.deleted.is_(False),
        )
        .order_by(WorkoutSession.started_at, WorkoutSession.id)
    )
    found: dict[str, list[tuple[UUID, list[tuple[Decimal | None, int | None]]]]] = {}
    for slug, session_id, kg, reps in rows:
        sessions = found.setdefault(slug, [])
        if not sessions or sessions[-1][0] != session_id:
            sessions.append((session_id, []))
        sessions[-1][1].append((kg, reps))
    return found


def _group_by_item(sets: Sequence[PerformedSet]) -> dict[tuple[str, str], list[PerformedSet]]:
    """Sets per (item, exercise), in the order the items were first done."""
    groups: dict[tuple[str, str], list[PerformedSet]] = {}
    for performed in sets:
        groups.setdefault((performed.item_id, performed.exercise_slug), []).append(performed)
    return groups


async def summarize(db: AsyncSession, session_id: UUID) -> SessionSummary:
    """What this session did compared with the user's earlier finished sessions.

    Working sets only (warm-ups never count towards records, spec §9.4). Records compare with
    every earlier finished session of the exercise, from any plan; `compared_to_last` with the
    most recent one.
    """
    session = await _get_session(db, session_id)
    sets = await _live_sets(db, session.id)
    groups = _group_by_item(sets)
    earlier = await _earlier_working_sets(db, session, sorted({slug for _, slug in groups}))

    items = []
    for (_, slug), item_sets in groups.items():
        working = [(s.weight_kg, s.reps) for s in item_sets if s.kind == "working"]
        today = set_stats(working)
        before = [set_stats(previous) for _, previous in earlier.get(slug, [])]
        records: list[RecordKind] = []
        if _beats(today.top_kg, (b.top_kg for b in before)):
            records.append("heaviest")
        if _beats(today.best_e1rm, (b.best_e1rm for b in before)):
            records.append("e1rm")
        if _beats(today.volume_kg, (b.volume_kg for b in before)):
            records.append("volume")
        compared = None
        if before and working:
            last = before[-1]
            delta = None
            if today.top_kg is not None and last.top_kg is not None:
                delta = today.top_kg - last.top_kg
            compared = ComparedToLast(
                kg_delta_top=delta, reps_delta_total=today.total_reps - last.total_reps
            )
        items.append(ItemSummary(exercise_slug=slug, records=records, compared_to_last=compared))

    # Until the phone sends the end time, the session lasts until its last set.
    ended = session.ended_at or max((s.completed_at for s in sets), default=session.started_at)
    duration = ended - session.started_at
    return SessionSummary(
        duration_s=max(0, round(duration.total_seconds())),
        predicted_s=session.predicted_s,
        items=items,
    )


# --- Finishing ----------------------------------------------------------------------------


def _planned_item(snapshot: Workout, item_id: str) -> ExerciseItem | None:
    for section in snapshot.sections:
        for item in section.items:
            if item.id == item_id and isinstance(item, ExerciseItem):
                return item
    return None  # a group member, or an exercise added during the session


def _as_logged(planned: ExerciseItem, item_sets: list[PerformedSet]) -> ExerciseItem | None:
    """The item with only the working sets that were done, so a skipped, added or deload-week
    set does not skew the comparison. A set beyond the plan repeats the last prescription."""
    positions = sorted({s.set_index for s in item_sets if s.kind == "working"})
    if not positions or not planned.sets:
        return None
    last = len(planned.sets) - 1
    return planned.model_copy(update={"sets": [planned.sets[min(i, last)] for i in positions]})


async def _learn_pace(db: AsyncSession, user_id: UUID, session: WorkoutSession) -> None:
    try:
        snapshot = Workout.model_validate(session.snapshot)
    except ValidationError:
        return  # validated on sync; an old or odd snapshot just teaches nothing
    settings = prediction_settings(await db.scalar(select(UserSettings)))
    for (item_id, slug), item_sets in _group_by_item(await _live_sets(db, session.id)).items():
        planned = _planned_item(snapshot, item_id)
        if planned is None or planned.exercise != slug:
            continue  # nothing was predicted for this exercise here (added, or swapped)
        done = _as_logged(planned, item_sets)
        if done is None:
            continue
        warmups_done = sum(1 for s in item_sets if s.kind == "warmup")
        predicted = predict_item(
            done,
            spr_default=settings.seconds_per_rep,
            setup_s=0,  # the stretch measured starts at the first set, after setting up
            warmup_count=warmups_done,
        ).total_s
        first_start = min(s.started_at for s in item_sets)
        last_end = max(s.completed_at for s in item_sets)
        actual = (last_end - first_start).total_seconds()
        if predicted > 0 and actual > 0:
            await add_time_ratio(db, user_id, slug, Decimal(actual) / Decimal(predicted))


async def finish_session(db: AsyncSession, user_id: UUID, session_id: UUID) -> SessionSummary:
    """Learn the user's pace from a finished session (only the first time), and summarise it.

    Safe to call again for the same session: `pace_learned` makes the learning happen once,
    even if the phone later reopens and re-finishes it.
    """
    session = await _get_session(db, session_id)
    if not session.pace_learned:
        await _learn_pace(db, user_id, session)
        session.pace_learned = True
        await db.flush()
    return await summarize(db, session.id)
