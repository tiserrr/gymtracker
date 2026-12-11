"""Everything the phone needs to do one workout, in one response it can keep for offline use.

For each exercise of the workout: the exercise itself and its substitutes, what was done last
time, the suggestion for today (spec §9.5), the warm-up sets (spec §9.4) and the weight step
of the +/- buttons. Plus the predicted time and whether this is a deload week.

"Last time" is the most recent *finished* session with working sets of that exercise, from any
plan: an abandoned or still-open session is not a fair base for progress.
"""

from collections.abc import Iterable
from dataclasses import replace
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise, ExerciseSubstitution, ExerciseText
from gymtracker.exercises.routes import summary_fields
from gymtracker.exercises.search import ExerciseSummary
from gymtracker.plans import service as plans
from gymtracker.plans.document import (
    ExerciseItem,
    GroupItem,
    Id,
    PlanDocument,
    ProgressionRule,
    SetPrescription,
    Workout,
)
from gymtracker.training.prediction import WorkoutPrediction, predict_workout
from gymtracker.training.progression import (
    DEFAULT_SET_FACTOR,
    LastSet,
    SetSuggestion,
    Suggestion,
    default_increment,
    deload_set_count,
    suggest,
)
from gymtracker.training.rounding import Units, increment_for, round_for_user
from gymtracker.training.warmup import WarmupSet, compute_warmups
from gymtracker.users.models import UserSettings
from gymtracker.users.settings_routes import Increments
from gymtracker.workouts.finish import load_corrections, prediction_settings

FALLBACK_LANG = "en"


class PrepareIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plan_id: UUID
    workout_id: Id


class LastSetOut(BaseModel):
    set_index: int  # position in the item; both halves of a one-sided set share it
    kg: Decimal | None
    reps: int | None
    side: str | None
    duration_s: int | None
    distance_m: int | None
    pain: int | None


class LastSession(BaseModel):
    date: date  # in the user's time zone
    sets: list[LastSetOut]


class SessionTemplate(BaseModel):
    """What the phone stores as the new session's snapshot and plan revision."""

    workout: Workout
    plan_revision_id: UUID


class PreparedItem(BaseModel):
    item_id: str  # an exercise item, or a member of a group
    group_id: str | None  # the superset or circuit a member belongs to
    exercise: ExerciseSummary | None  # None: the exercise is no longer in the library
    substitutes: list[ExerciseSummary]
    last: LastSession | None
    suggestion: Suggestion
    warmups: list[WarmupSet]
    step_kg: Decimal  # the user's weight step for this equipment


class PreparedWorkout(BaseModel):
    session_template: SessionTemplate
    items: list[PreparedItem]
    prediction: WorkoutPrediction
    deload_week: bool


# --- Dates --------------------------------------------------------------------------------


def local_today(now: datetime, timezone: str) -> date:
    """The user's calendar date at `now`, from their own time zone, never the server's."""
    return now.astimezone(ZoneInfo(timezone)).date()


def is_deload_week(doc: PlanDocument, today: date) -> bool:
    """Week 1 starts on `started_on`; every `every_weeks`-th week is a deload week."""
    if doc.deload is None or doc.started_on is None or today < doc.started_on:
        return False
    week = (today - doc.started_on).days // 7 + 1
    return week % doc.deload.every_weeks == 0


def deloaded(workout: Workout, set_factor: float) -> Workout:
    """The workout as done in a deload week: fewer working sets (and group rounds)."""
    sections = []
    for section in workout.sections:
        items: list[ExerciseItem | GroupItem] = []
        for item in section.items:
            if isinstance(item, ExerciseItem):
                keep = deload_set_count(len(item.sets), set_factor)
                items.append(item.model_copy(update={"sets": item.sets[:keep]}))
            else:
                rounds = deload_set_count(item.rounds, set_factor)
                items.append(item.model_copy(update={"rounds": rounds}))
        sections.append(section.model_copy(update={"items": items}))
    return workout.model_copy(update={"sections": sections})


# --- What each item asks for --------------------------------------------------------------


class Planned:
    """One exercise to prepare: an exercise item, or a group member as `rounds` sets."""

    def __init__(
        self,
        item_id: str,
        group_id: str | None,
        slug: str,
        sets: list[SetPrescription],
        item: ExerciseItem | None,
    ) -> None:
        self.item_id = item_id
        self.group_id = group_id
        self.slug = slug
        self.sets = sets
        self.rule = item.progression if item else ProgressionRule()
        self.warmup = item.warmup if item else None


def planned_items(workout: Workout) -> list[Planned]:
    planned: list[Planned] = []
    for section in workout.sections:
        for item in section.items:
            if isinstance(item, ExerciseItem):
                planned.append(Planned(item.id, None, item.exercise, item.sets, item))
                continue
            assert isinstance(item, GroupItem)
            for member in item.members:
                # Each round is one set of the member; rest belongs to the round, not the set.
                rounds = [
                    SetPrescription(
                        id=f"{member.id}-{n}",
                        target=member.target,
                        weight_kg=member.weight_kg,
                        rest_s=0,
                        side=member.side,
                    )
                    for n in range(item.rounds)
                ]
                planned.append(Planned(member.id, item.id, member.exercise, rounds, None))
    return planned


# --- Loading ------------------------------------------------------------------------------


async def _summaries(
    db: AsyncSession, slugs: Iterable[str], lang: str
) -> dict[str, tuple[Exercise, ExerciseSummary]]:
    """Library rows (shared and the caller's own) by slug, named in `lang` or else English."""
    rows = await db.execute(
        select(Exercise, ExerciseText)
        .join(ExerciseText, ExerciseText.exercise_id == Exercise.id)
        .where(Exercise.slug.in_(set(slugs)), ExerciseText.lang.in_([lang, FALLBACK_LANG]))
    )
    found: dict[str, tuple[Exercise, ExerciseSummary]] = {}
    for exercise, text_row in rows:
        if exercise.slug not in found or text_row.lang == lang:
            summary = ExerciseSummary(**summary_fields(exercise, text_row))
            found[exercise.slug] = (exercise, summary)
    return found


async def _substitutes(
    db: AsyncSession,
    doc: PlanDocument,
    exercises: dict[str, tuple[Exercise, ExerciseSummary]],
    lang: str,
) -> dict[str, list[ExerciseSummary]]:
    """Per slug: the library's swaps, then the plan's own substitution table (no repeats)."""
    by_id = {exercise.id: slug for slug, (exercise, _) in exercises.items()}
    swaps: dict[str, list[str]] = {slug: [] for slug in exercises}
    rows = await db.execute(
        select(ExerciseSubstitution.from_id, Exercise.slug)
        .join(Exercise, Exercise.id == ExerciseSubstitution.to_id)
        .where(ExerciseSubstitution.from_id.in_(by_id))
        .order_by(Exercise.slug)
    )
    for from_id, to_slug in rows:
        swaps[by_id[from_id]].append(to_slug)
    for rule in doc.substitutions:
        if rule.avoid in swaps:
            swaps[rule.avoid].append(rule.use)

    targets = await _summaries(db, {s for found in swaps.values() for s in found}, lang)
    result: dict[str, list[ExerciseSummary]] = {}
    for slug, found in swaps.items():
        unique = list(dict.fromkeys(s for s in found if s in targets and s != slug))
        result[slug] = [targets[s][1] for s in unique]
    return result


# The latest finished session per exercise, then that session's working sets of it.
_LAST_SESSIONS_SQL = text(
    """
    WITH latest AS (
        SELECT DISTINCT ON (ps.exercise_slug) ps.exercise_slug, ps.session_id, s.started_at
        FROM performed_sets ps
        JOIN workout_sessions s ON s.id = ps.session_id
        WHERE s.status = 'finished' AND ps.kind = 'working' AND NOT ps.deleted
          AND ps.exercise_slug = ANY(:slugs)
        ORDER BY ps.exercise_slug, s.started_at DESC, s.id
    )
    SELECT ps.exercise_slug, latest.started_at, ps.set_index, ps.weight_kg, ps.reps, ps.side,
           ps.duration_s, ps.distance_m, ps.pain
    FROM performed_sets ps
    JOIN latest ON latest.session_id = ps.session_id AND latest.exercise_slug = ps.exercise_slug
    WHERE ps.kind = 'working' AND NOT ps.deleted
    ORDER BY ps.exercise_slug, ps.set_index, ps.started_at
    """
)


async def _last_sessions(
    db: AsyncSession, slugs: Iterable[str], timezone: str
) -> dict[str, LastSession]:
    rows = await db.execute(_LAST_SESSIONS_SQL, {"slugs": sorted(set(slugs))})
    found: dict[str, LastSession] = {}
    for row in rows:
        last = found.setdefault(
            row.exercise_slug,
            LastSession(date=local_today(row.started_at, timezone), sets=[]),
        )
        last.sets.append(
            LastSetOut(
                set_index=row.set_index,
                kg=row.weight_kg,
                reps=row.reps,
                side=row.side,
                duration_s=row.duration_s,
                distance_m=row.distance_m,
                pain=row.pain,
            )
        )
    return found


# --- Suggestions --------------------------------------------------------------------------


def for_progression(last: LastSession) -> list[LastSet]:
    """Last time's sets as `suggest` lines them up: one per position in the item.

    The left and right halves of a one-sided set share a position, so they are folded into
    one, taking the weaker side: the next step up has to suit both.
    """
    by_index: dict[int, list[LastSetOut]] = {}
    for performed in last.sets:
        by_index.setdefault(performed.set_index, []).append(performed)
    folded = []
    for index in sorted(by_index):
        halves = by_index[index]
        weights = [h.kg for h in halves if h.kg is not None]
        reps = [h.reps for h in halves if h.reps is not None]
        folded.append(
            LastSet(kg=min(weights, default=None), reps=min(reps, default=None), side=None)
        )
    return folded


def _rounded(suggestion: Suggestion, step: Decimal, units: Units) -> Suggestion:
    """An increased weight rounded to what the user can load, in the unit they load.

    Only an increase is a new weight. Every other reason repeats a weight the user logged or
    planned, which is exactly what they can load: rounding it again would turn 135 lb into
    132.3 lb, or 61 kg into 60.
    """
    if suggestion.reason != "increase":
        return suggestion
    sets = [
        SetSuggestion(None if s.kg is None else round_for_user(s.kg, step, units), s.reps)
        for s in suggestion.sets
    ]
    return replace(suggestion, sets=sets)


def _first_weight(values: Iterable[Decimal | None]) -> Decimal | None:
    return next((kg for kg in values if kg is not None and kg > 0), None)


# --- Putting it together ------------------------------------------------------------------


async def prepare_workout(
    db: AsyncSession, plan_id: UUID, workout_id: str, now: datetime
) -> PreparedWorkout:
    """Prepare one workout of the caller's plan (404 for a plan or workout that is not theirs)."""
    plan = await plans.get_plan(db, plan_id)
    revision = await plans.current_revision(db, plan)
    doc = plans.document_of(revision)
    workout = next((w for w in doc.workouts if w.id == workout_id), None)
    if workout is None:
        raise ApiError("workout_not_found", 404)

    settings = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    increments = Increments.model_validate(settings.increments)
    units: Units = "lb" if settings.units == "lb" else "kg"
    deload_week = is_deload_week(doc, local_today(now, settings.timezone))
    set_factor = doc.deload.set_factor if doc.deload else DEFAULT_SET_FACTOR

    planned = planned_items(workout)
    slugs = [p.slug for p in planned]
    exercises = await _summaries(db, slugs, settings.locale)
    substitutes = await _substitutes(db, doc, exercises, settings.locale)
    history = await _last_sessions(db, slugs, settings.timezone)

    items = []
    for p in planned:
        exercise = exercises.get(p.slug)
        equipment = exercise[0].equipment if exercise else ""
        body_region = exercise[0].body_region if exercise else ""
        step = increment_for(equipment, increments)
        last = history.get(p.slug)
        pains = [s.pain for s in last.sets if s.pain is not None] if last else []
        suggestion = _rounded(
            suggest(
                p.rule,
                p.sets,
                for_progression(last) if last else None,
                last_max_pain=max(pains, default=None),
                step=default_increment(body_region, equipment),
                deload_week=deload_week,
                set_factor=set_factor,
            ),
            step,
            units,
        )
        warmups: list[WarmupSet] = []
        if p.warmup is not None:
            # Spec §9.4: last session's heaviest working set, else the planned weight.
            heaviest = max((s.kg for s in last.sets if s.kg), default=None) if last else None
            warmups = compute_warmups(
                p.warmup,
                working_kg=heaviest or _first_weight(s.weight_kg for s in p.sets),
                first_working_kg=_first_weight(s.kg for s in suggestion.sets),
                step=step,
                units=units,
            )
        items.append(
            PreparedItem(
                item_id=p.item_id,
                group_id=p.group_id,
                exercise=exercise[1] if exercise else None,
                substitutes=substitutes.get(p.slug, []),
                last=last,
                suggestion=suggestion,
                warmups=warmups,
                step_kg=step,
            )
        )

    # What will be done today: in a deload week the snapshot and the prediction have the fewer
    # sets too, so the time is not overstated and pace learning compares like with like.
    # (Suggestions above use the full plan: `suggest` applies the deload factor itself.)
    today_workout = deloaded(workout, set_factor) if deload_week else workout
    prediction = predict_workout(
        today_workout,
        settings=prediction_settings(settings),
        # Groups have no warm-ups; an exercise item has as many as were prepared.
        warmup_counts={i.item_id: len(i.warmups) for i in items if i.group_id is None},
        corrections=await load_corrections(db),
    )
    return PreparedWorkout(
        session_template=SessionTemplate(workout=today_workout, plan_revision_id=revision.id),
        items=items,
        prediction=prediction,
        deload_week=deload_week,
    )
