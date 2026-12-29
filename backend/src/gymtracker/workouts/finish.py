"""Finishing a session: what changed since last time, and how long each exercise really took.

`summarize` only reads, so the summary can be asked for again at any time. It is also the only
reader of the history: `finish_session` learns the user's pace and nothing else. Sync calls it
when a finished session is written, and the session's `pace_learned` flag makes sure each
session teaches only once.

The summary is seen from the session's own place in the history: a heavier session done later
changes nothing in it. The plates it won are the plates after it minus the plates before it
(ADR 0005); nothing is stored.

Pace: for each exercise the time from the first set's start to the last set's end (warm-ups
included) is compared with the prediction for the same stretch (its work, the rest between its
sets and its warm-ups; not the setup before it), counting only the working sets actually done.
The ratio actual / predicted is kept per user and exercise, last 10 only, and
`correction_factor` turns them into the factor that predictions apply to that same stretch once
there are at least 3 (spec §9.6, ruling R16).
"""

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ValidationError
from sqlalchemy import and_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise, ExerciseText
from gymtracker.plans.document import ExerciseItem, Workout
from gymtracker.progress.bests import LoggedFact, marks
from gymtracker.progress.facts import (
    LastSetOut,
    SetFigures,
    Stack,
    Totals,
    best_figures,
    by_lift,
    figures_of,
    last_set_out,
    last_sets_of,
    load_facts,
    logged_by_lift,
    recent_stacks,
    records_of,
    sessions_of,
    totals_of,
)
from gymtracker.progress.plates import Family, Units, in_units, lifted, milestones_won, won
from gymtracker.training.e1rm import epley
from gymtracker.training.prediction import PredictionSettings, correction_factor, predict_item
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import PerformedSet, TimeCorrection, WorkoutSession

RecordKind = Literal["heaviest", "e1rm", "volume"]
RATIO_RANGE = (Decimal("0.1"), Decimal(10))  # an outlier (a set left open overnight) stays sane
RATIO_PLACES = Decimal("0.001")
STACKS = 6  # the stacks of the Wall that Finish shows


class ComparedToLast(BaseModel):
    kg_delta_top: Decimal | None  # today's heaviest working set minus last time's
    reps_delta_total: int  # today's working reps minus last time's


class ItemSummary(BaseModel):
    exercise_slug: str
    records: list[RecordKind]
    compared_to_last: ComparedToLast | None  # None: first time, or no working sets today
    best: SetFigures | None  # today's best set (spec §5.5); None: no working set
    last_best: SetFigures | None  # the best set of the lift's session before; None: first time
    last_sets: list[LastSetOut]  # that session's sets, for "Last time" beside each set


class PlateOut(BaseModel):
    family: Family
    value: Decimal  # in the user's unit; a weight, a number of workouts, or tonnes (tons)
    slug: str | None  # the lift, for a weight plate
    name: str | None


class SessionSummary(BaseModel):
    duration_s: int
    predicted_s: int | None
    items: list[ItemSummary]
    plates: list[PlateOut]  # won in this session, highest first
    record_set_ids: list[UUID]  # the personal-best sets of this session, in the order done
    sets: int
    volume_kg: Decimal
    totals: Totals  # up to and including this session
    stacks: list[Stack]  # the last 6 workouts up to this one, oldest first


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


def group_by_item(sets: Sequence[PerformedSet]) -> dict[tuple[str, str], list[PerformedSet]]:
    """Sets per (item, exercise), in the order the items were first done."""
    groups: dict[tuple[str, str], list[PerformedSet]] = {}
    for performed in sets:
        groups.setdefault((performed.item_id, performed.exercise_slug), []).append(performed)
    return groups


@dataclass(frozen=True)
class _Lift:
    equipment: str
    name: str | None


async def _lifts(db: AsyncSession, slugs: Collection[str], lang: str) -> dict[str, _Lift]:
    """Equipment and name (in `lang`, else English, else None) of the library's exercises.

    An exercise with no text in either language is still found, so its equipment still counts.
    """
    rows = await db.execute(
        select(Exercise.slug, Exercise.equipment, ExerciseText.lang, ExerciseText.name)
        .outerjoin(
            ExerciseText,
            and_(ExerciseText.exercise_id == Exercise.id, ExerciseText.lang.in_([lang, "en"])),
        )
        .where(Exercise.slug.in_(set(slugs)))
    )
    found: dict[str, _Lift] = {}
    for slug, equipment, row_lang, name in rows:
        if slug not in found or row_lang == lang:
            found[slug] = _Lift(equipment, name)
    return found


def _won_plates(
    before: Sequence[LoggedFact],
    after: Sequence[LoggedFact],
    today: Collection[str],
    lifts: Mapping[str, _Lift],
    units: Units,
) -> list[PlateOut]:
    """The plates `after` has that `before` did not, highest first (ADR 0005).

    Highest: weight plates by how far they are above the lift's start, then workouts done, then
    weight lifted. A lift missing from the library uses the default ladder, as on the phone.
    """
    weight: list[tuple[Decimal, PlateOut]] = []
    sets_before, sets_after = by_lift(before), by_lift(after)
    for slug in sorted(today):
        # A lift gone from the library has no equipment: the phone then uses the default ladder
        # too (`ladder("")`), so both award the same plates.
        lift = lifts.get(slug, _Lift("", None))
        now = marks(sets_after[slug])
        if now.start_kg is None or now.best_kg is None:
            continue
        start = in_units(now.start_kg, units)
        earlier = marks(sets_before.get(slug, []))
        reached = won(start, in_units(now.best_kg, units), lift.equipment, units)
        already = (
            won(start, in_units(earlier.best_kg, units), lift.equipment, units)
            if earlier.start_kg is not None and earlier.best_kg is not None
            else []
        )
        weight += [
            (
                plate / max(start, Decimal(1)),
                PlateOut(family="weight", value=plate, slug=slug, name=lift.name),
            )
            for plate in reached
            if plate not in already
        ]
    weight.sort(key=lambda found: (found[0], found[1].value), reverse=True)

    totals_before, totals_after = totals_of(before), totals_of(after)
    workouts = [
        Decimal(n)
        for n in milestones_won("workouts", Decimal(totals_after.workouts))
        if n > totals_before.workouts
    ]
    tonnes_before = lifted(totals_before.volume_kg, units)
    tonnes = [
        n
        for n in milestones_won("lifted", lifted(totals_after.volume_kg, units))
        if n > tonnes_before
    ]
    return [
        *(plate for _, plate in weight),
        *(PlateOut(family="workouts", value=n, slug=None, name=None) for n in reversed(workouts)),
        *(PlateOut(family="lifted", value=n, slug=None, name=None) for n in reversed(tonnes)),
    ]


async def summarize(db: AsyncSession, session_id: UUID) -> SessionSummary:
    """What this session did compared with the user's earlier finished sessions.

    Working sets only (warm-ups never count towards records, spec §9.4). Records compare with
    every earlier finished session of the exercise, from any plan; `compared_to_last` with the
    most recent one. The history ends at this session: later ones do not change its summary.
    """
    session = await _get_session(db, session_id)
    sets = await _live_sets(db, session.id)
    settings = await db.scalar(select(UserSettings))
    zone = ZoneInfo(settings.timezone if settings else "UTC")
    units: Units = "lb" if settings is not None and settings.units == "lb" else "kg"

    after = await load_facts(db, zone, through=session)  # this session too, once it is finished
    before = [logged for logged in after if logged.session_id != session.id]
    this = [logged for logged in after if logged.session_id == session.id]
    earlier = logged_by_lift(before)

    items = []
    for (_, slug), item_sets in group_by_item(sets).items():
        working = [s for s in item_sets if s.kind == "working"]
        today = set_stats((s.weight_kg, s.reps) for s in working)
        history = sessions_of(earlier.get(slug, []))
        before_stats = [set_stats((x.fact.kg, x.fact.reps) for x in prior) for prior in history]
        records: list[RecordKind] = []
        if _beats(today.top_kg, (b.top_kg for b in before_stats)):
            records.append("heaviest")
        if _beats(today.best_e1rm, (b.best_e1rm for b in before_stats)):
            records.append("e1rm")
        if _beats(today.volume_kg, (b.volume_kg for b in before_stats)):
            records.append("volume")
        compared = None
        if before_stats and working:
            last = before_stats[-1]
            delta = None
            if today.top_kg is not None and last.top_kg is not None:
                delta = today.top_kg - last.top_kg
            compared = ComparedToLast(
                kg_delta_top=delta, reps_delta_total=today.total_reps - last.total_reps
            )
        last_sets = last_sets_of(earlier.get(slug, []))
        items.append(
            ItemSummary(
                exercise_slug=slug,
                records=records,
                compared_to_last=compared,
                best=best_figures(
                    SetFigures(
                        kg=s.weight_kg, reps=s.reps, seconds=s.duration_s, meters=s.distance_m
                    )
                    for s in working
                ),
                last_best=best_figures(figures_of(logged.fact) for logged in last_sets),
                last_sets=[last_set_out(logged) for logged in last_sets],
            )
        )

    # Until the phone sends the end time, the session lasts until its last set. Made-up set times
    # say nothing about it: 0, which the app does not show.
    timed = sets if session.times_known else []
    ended = session.ended_at or max((s.completed_at for s in timed), default=session.started_at)
    duration = ended - session.started_at
    slugs = {logged.fact.slug for logged in this}
    lifts = await _lifts(db, slugs, settings.locale if settings else "en")
    records_after = records_of(after)
    done = totals_of(this)
    return SessionSummary(
        duration_s=max(0, round(duration.total_seconds())),
        predicted_s=session.predicted_s,
        items=items,
        plates=_won_plates(before, after, slugs, lifts, units),
        record_set_ids=[UUID(x.fact.id) for x in this if x.fact.id in records_after],
        sets=done.sets,
        volume_kg=done.volume_kg,
        totals=totals_of(after),
        stacks=await recent_stacks(db, zone, STACKS, after),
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
    for (item_id, slug), item_sets in group_by_item(await _live_sets(db, session.id)).items():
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


async def finish_session(db: AsyncSession, user_id: UUID, session_id: UUID) -> None:
    """Learn the user's pace from a finished session (only the first time), unless its times are
    made up (`times_known`).

    It reads no history beyond the session itself; `summarize` does that, when asked.
    Safe to call again for the same session: `pace_learned` makes the learning happen once,
    even if the phone later reopens and re-finishes it.
    """
    session = await _get_session(db, session_id)
    if session.times_known and not session.pace_learned:
        await _learn_pace(db, user_id, session)
        session.pace_learned = True
        await db.flush()
