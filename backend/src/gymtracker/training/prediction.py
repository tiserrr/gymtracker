"""How long a workout takes (spec §9.6). Pure arithmetic on the plan; no database.

Per exercise: the time spent doing sets ("work"), the rest after every set but the last, any
warm-up sets, and a fixed setup time. A group (superset or circuit) is its rounds of work, the
rest between rounds, and one setup.

The learned correction (per exercise: actual time divided by predicted time) multiplies the
same stretch it was measured on: from the start of the first set to the end of the last, so
work, rest between sets and warm-ups, but not the setup before the exercise (ruling R16,
spec §9.6: "the user rests 20% longer than planned").
"""

from dataclasses import dataclass
from statistics import median

from gymtracker.plans.document import (
    DistanceTarget,
    ExerciseItem,
    IntervalTarget,
    Item,
    RepsTarget,
    Target,
    TimeTarget,
    Workout,
)

WARMUP_REPS = 10
WARMUP_REST_S = 60
WALKING_PACE_M_PER_S = 3.5  # used for a distance with no estimated time
MIN_SESSIONS_FOR_CORRECTION = 3
CORRECTION_WINDOW = 10
CORRECTION_RANGE = (0.5, 2.0)


@dataclass(frozen=True)
class PredictionSettings:
    """The user's defaults: seconds per rep, and setup time per exercise."""

    seconds_per_rep: float
    setup_s: int


@dataclass(frozen=True)
class ItemPrediction:
    work_s: int  # time under load, without rest, warm-ups or setup
    total_s: int


@dataclass(frozen=True)
class WorkoutPrediction:
    total_s: int
    by_section: dict[str, int]  # section id -> seconds
    by_item: dict[str, int]  # item id -> seconds


def work_seconds(target: Target, spr: float) -> int:
    """Seconds one set of this target takes (the top of a range: plan for the long case)."""
    if isinstance(target, RepsTarget):
        return round(target.max * spr)
    if isinstance(target, TimeTarget):
        return target.max_s
    if isinstance(target, DistanceTarget):
        if target.estimated_s is not None:
            return target.estimated_s
        return round(target.meters / WALKING_PACE_M_PER_S)
    assert isinstance(target, IntervalTarget)
    return target.rounds * (target.work_s + target.easy_s)


def predict_item(
    item: Item, *, spr_default: float, setup_s: int, warmup_count: int
) -> ItemPrediction:
    """Seconds for one plan item. `warmup_count` is how many warm-up sets will be done."""
    if isinstance(item, ExerciseItem):
        spr = item.seconds_per_rep if item.seconds_per_rep is not None else spr_default
        # A set on "each" side is done twice (once per side); rest comes once.
        work = sum(work_seconds(s.target, spr) * (2 if s.side == "each" else 1) for s in item.sets)
        rest = sum(s.rest_s for s in item.sets[:-1])
        warmups = warmup_count * (round(WARMUP_REPS * spr) + WARMUP_REST_S)
        return ItemPrediction(work, work + rest + warmups + setup_s)

    round_work = sum(
        work_seconds(m.target, spr_default) * (2 if m.side == "each" else 1) for m in item.members
    )
    work = item.rounds * round_work
    rest = (item.rounds - 1) * item.rest_after_round_s
    return ItemPrediction(work, work + rest + setup_s)


def predict_workout(
    workout: Workout,
    *,
    settings: PredictionSettings,
    warmup_counts: dict[str, int],
    corrections: dict[str, float],
) -> WorkoutPrediction:
    """Seconds for a whole workout, by section and by item.

    `warmup_counts` maps an item id to its number of warm-up sets (missing: none).
    `corrections` maps an exercise slug to its learned factor; groups are never corrected.
    """
    by_section: dict[str, int] = {}
    by_item: dict[str, int] = {}
    for section in workout.sections:
        section_total = 0
        for item in section.items:
            predicted = predict_item(
                item,
                spr_default=settings.seconds_per_rep,
                setup_s=settings.setup_s,
                warmup_count=warmup_counts.get(item.id, 0),
            )
            factor = corrections.get(item.exercise, 1.0) if isinstance(item, ExerciseItem) else 1.0
            stretch = predicted.total_s - settings.setup_s  # what the factor was measured on
            total = predicted.total_s + round(stretch * (factor - 1))
            by_item[item.id] = total
            section_total += total
        by_section[section.id] = section_total
    return WorkoutPrediction(sum(by_section.values()), by_section, by_item)


def correction_factor(ratios: list[float]) -> float | None:
    """The learned pace factor from past actual/predicted ratios, or None if too few sessions.

    The median of the last 10 (one odd session barely moves it), kept within 0.5 to 2.0.
    """
    if len(ratios) < MIN_SESSIONS_FOR_CORRECTION:
        return None
    low, high = CORRECTION_RANGE
    return min(high, max(low, median(ratios[-CORRECTION_WINDOW:])))
