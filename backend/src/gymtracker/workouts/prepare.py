"""Everything the phone needs to do one workout, in one response it can keep for offline use.

For each exercise of the workout: the exercise itself and its substitutes, what was done last
time, the suggestion for today (spec §9.5), the warm-up sets (spec §9.4) and the weight step
of the +/- buttons. Plus the predicted time and whether this is a deload week.

"Last time" is the most recent *finished* session with working sets of that exercise, from any
plan: an abandoned or still-open session is not a fair base for progress.

The phone rewards a set without signal, so each exercise (and each of its substitutes) also
carries its marks, and the workout carries the user's totals and last stacks (spec §5). All of
it is worked out from one read of the user's working sets (`progress/facts.py`).
"""

from collections.abc import Iterable
from dataclasses import replace
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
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
    Workout,
)
from gymtracker.plans.models import PlanRevision
from gymtracker.progress.bests import LoggedFact, marks
from gymtracker.progress.facts import (
    LastSetOut,
    MarksOut,
    Stack,
    Totals,
    highest_pain,
    last_set_out,
    last_sets_of,
    load_facts,
    logged_by_lift,
    recent_stacks,
    totals_of,
)
from gymtracker.progress.held import Held, held_lifts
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
from gymtracker.workouts.models import WorkoutSession
from gymtracker.workouts.planned import is_deload_week, planned_items

FALLBACK_LANG = "en"
STACKS = 5  # the stacks of the Wall that Today and Lift show


class PrepareIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plan_id: UUID
    workout_id: Id


class LastSession(BaseModel):
    date: date  # in the user's time zone
    sets: list[LastSetOut]


class SessionTemplate(BaseModel):
    """What the phone stores as the new session's snapshot and plan revision."""

    workout: Workout
    plan_revision_id: UUID | None  # None: an open workout sent without one


class SubstituteOut(ExerciseSummary):
    """A substitute and why it suits: the library's sentence, or the plan's own (None: none).

    `held` as everywhere else (`progress/held.py`): such a lift has no goal plate after a swap.
    """

    reason: str | None
    held: Held | None


class PreparedItem(BaseModel):
    item_id: str  # an exercise item, or a member of a group
    group_id: str | None  # the superset or circuit a member belongs to
    exercise: ExerciseSummary | None  # None: the exercise is no longer in the library
    substitutes: list[SubstituteOut]
    last: LastSession | None
    suggestion: Suggestion
    warmups: list[WarmupSet]
    step_kg: Decimal  # the user's weight step for this equipment
    marks: MarksOut | None  # None: the lift was never done (a new lift has no plates)
    substitute_marks: dict[str, MarksOut]  # by slug, for the substitutes that were done


class PaceOut(BaseModel):
    """The user's own timings, for exercises the prediction does not have (a swap, an extra)."""

    seconds_per_rep: float
    setup_s: int


class PreparedWorkout(BaseModel):
    session_template: SessionTemplate
    items: list[PreparedItem]
    prediction: WorkoutPrediction
    deload_week: bool
    totals: Totals  # everything finished so far
    stacks: list[Stack]  # the last 5 workouts, oldest first
    pace: PaceOut


# --- Dates --------------------------------------------------------------------------------


def local_today(now: datetime, timezone: str) -> date:
    """The user's calendar date at `now`, from their own time zone, never the server's."""
    return now.astimezone(ZoneInfo(timezone)).date()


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
    held: dict[str, Held],
) -> dict[str, list[SubstituteOut]]:
    """Per slug: the library's swaps, then the plan's own substitution table (no repeats).

    A swap found twice keeps the library's reason. Still two queries for any number of lifts.
    """
    by_id = {exercise.id: slug for slug, (exercise, _) in exercises.items()}
    swaps: dict[str, list[tuple[str, str | None]]] = {slug: [] for slug in exercises}
    rows = await db.execute(
        select(ExerciseSubstitution.from_id, Exercise.slug, ExerciseSubstitution.reason)
        .join(Exercise, Exercise.id == ExerciseSubstitution.to_id)
        .where(ExerciseSubstitution.from_id.in_(by_id))
        .order_by(Exercise.slug)
    )
    for from_id, to_slug, reason in rows:
        swaps[by_id[from_id]].append((to_slug, reason.get(lang) or reason.get(FALLBACK_LANG)))
    for rule in doc.substitutions:
        if rule.avoid in swaps:
            swaps[rule.avoid].append((rule.use, rule.reason.strip() or None))

    targets = await _summaries(db, {s for found in swaps.values() for s, _ in found}, lang)
    result: dict[str, list[SubstituteOut]] = {}
    for slug, found in swaps.items():
        unique: dict[str, str | None] = {}
        for to_slug, reason in found:
            if to_slug in targets and to_slug != slug and to_slug not in unique:
                unique[to_slug] = reason
        result[slug] = [
            SubstituteOut(**targets[s][1].model_dump(), reason=reason, held=held.get(s))
            for s, reason in unique.items()
        ]
    return result


def last_session(lift: list[LoggedFact]) -> LastSession | None:
    """The lift's latest finished session, with its working sets (None: never done)."""
    sets = last_sets_of(lift)
    if not sets:
        return None
    return LastSession(date=sets[0].day, sets=[last_set_out(logged) for logged in sets])


def marks_of(history: dict[str, list[LoggedFact]], slug: str) -> MarksOut | None:
    lift = history.get(slug)
    return MarksOut.of(marks([logged.fact for logged in lift])) if lift else None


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
    db: AsyncSession,
    plan_id: UUID,
    workout_id: str,
    now: datetime,
    facts: list[LoggedFact] | None = None,
) -> PreparedWorkout:
    """Prepare one workout of the caller's plan (404 for a plan or workout that is not theirs).

    Pass `facts` already loaded (all lifts, the user's zone) to avoid reading them again.
    """
    plan = await plans.get_plan(db, plan_id)
    revision = await plans.current_revision(db, plan)
    doc = plans.document_of(revision)
    workout = next((w for w in doc.workouts if w.id == workout_id), None)
    if workout is None:
        raise ApiError("workout_not_found", 404)

    settings = await _settings(db)
    today = local_today(now, settings.timezone)
    return await _prepared(db, doc, workout, revision.id, settings, today, facts)


async def prepare_session(db: AsyncSession, session: WorkoutSession) -> PreparedWorkout:
    """Prepare a workout already begun, to go on with it on another device.

    Its plan may have changed since. The workout is the one it was started with: from its own
    plan revision, in the week it was started in. The figures (last time, marks, suggestions)
    are those of now.
    """
    settings = await _settings(db)
    day = local_today(session.started_at, settings.timezone)
    if session.plan_revision_id is not None:
        revision = await db.get_one(PlanRevision, session.plan_revision_id)
        doc = plans.document_of(revision)
        workout = next((w for w in doc.workouts if w.id == session.workout_id), None)
        if workout is not None:
            return await _prepared(db, doc, workout, revision.id, settings, day, None)
    # Sent without its plan: the workout as it was last sent, which already has the sets of a
    # lighter week, stands for a plan with nothing else in it.
    workout = Workout.model_validate(session.snapshot)
    doc = PlanDocument(name=workout.name, schedule="rotation", workouts=[workout])
    return await _prepared(db, doc, workout, None, settings, day, None)


async def _settings(db: AsyncSession) -> UserSettings:
    settings: UserSettings | None = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    return settings


async def _prepared(
    db: AsyncSession,
    doc: PlanDocument,
    workout: Workout,
    revision_id: UUID | None,
    settings: UserSettings,
    today: date,
    facts: list[LoggedFact] | None,
) -> PreparedWorkout:
    """One workout of `doc`, as it is done on `today`."""
    increments = Increments.model_validate(settings.increments)
    units: Units = "lb" if settings.units == "lb" else "kg"
    deload_week = is_deload_week(doc, today)
    set_factor = doc.deload.set_factor if doc.deload else DEFAULT_SET_FACTOR

    planned = planned_items(workout)
    slugs = [p.slug for p in planned]
    exercises = await _summaries(db, slugs, settings.locale)
    zone = ZoneInfo(settings.timezone)
    facts = await load_facts(db, zone) if facts is None else facts
    history = logged_by_lift(facts)
    held = held_lifts(doc, facts, today)
    substitutes = await _substitutes(db, doc, exercises, settings.locale, held)

    items = []
    for p in planned:
        exercise = exercises.get(p.slug)
        equipment = exercise[0].equipment if exercise else ""
        body_region = exercise[0].body_region if exercise else ""
        step = increment_for(equipment, increments)
        last = last_session(history.get(p.slug, []))
        suggestion = _rounded(
            suggest(
                p.rule,
                p.sets,
                for_progression(last) if last else None,
                last_max_pain=highest_pain(s.pain for s in last.sets) if last else None,
                step=default_increment(body_region, equipment),
                deload_week=deload_week,
                set_factor=set_factor,
            ),
            step,
            units,
        )
        warmups: list[WarmupSet] = []
        # Only a lift with weight warms up: a bodyweight one has no weight to type (spec §9.4).
        weighted = exercise is None or exercise[0].measure == "weight_reps"
        if p.warmup is not None and weighted:
            # Spec §9.4: last session's heaviest working set, else the planned weight; with
            # neither, the sets keep their reps and the user types the weight.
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
                marks=marks_of(history, p.slug),
                substitute_marks={
                    sub.slug: found
                    for sub in substitutes.get(p.slug, [])
                    if (found := marks_of(history, sub.slug)) is not None
                },
            )
        )

    # What will be done today: in a deload week the snapshot and the prediction have the fewer
    # sets too, so the time is not overstated and pace learning compares like with like.
    # (Suggestions above use the full plan: `suggest` applies the deload factor itself.)
    today_workout = deloaded(workout, set_factor) if deload_week else workout
    timings = prediction_settings(settings)
    prediction = predict_workout(
        today_workout,
        settings=timings,
        # Groups have no warm-ups; an exercise item has as many as were prepared.
        warmup_counts={i.item_id: len(i.warmups) for i in items if i.group_id is None},
        corrections=await load_corrections(db),
    )
    return PreparedWorkout(
        session_template=SessionTemplate(workout=today_workout, plan_revision_id=revision_id),
        items=items,
        prediction=prediction,
        deload_week=deload_week,
        totals=totals_of(facts),
        stacks=await recent_stacks(db, zone, STACKS, facts),
        pace=PaceOut(seconds_per_rep=timings.seconds_per_rep, setup_s=timings.setup_s),
    )
