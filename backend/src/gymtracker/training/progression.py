"""What to suggest for each set next time (spec §9.5). Pure: the caller loads the history.

Default rule is double progression: first add reps, then add weight. Checked in this order:

1. No history: the planned weights and rep minimum (or nothing: "pick a comfortable weight").
2. Deload week: last weights, with `ceil(n x set_factor)` of the planned sets (at least 1).
3. Pain at or above the rule's limit last time: same weights, no increase.
4. Rule "none", or a target that is not a rep range (time, distance, intervals): repeat last
   values. There is no range to progress through, so the user decides.
5. Every set reached the top of its range: add the increment, go back to the range minimum.
6. Otherwise: same weight, one more rep per set (never above the range top).

Suggestions line up with last time's sets by position. If the plan now has more sets than
were done, the extra ones copy the last suggestion; if fewer, the rest are left out.
Bodyweight sets (no weight) never get a weight increase; they just add reps.
"""

import math
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from gymtracker.plans.document import ProgressionRule, RepsTarget, SetPrescription, Side

Reason = Literal["no_history", "increase", "same_more_reps", "hold_pain", "deload", "manual"]
DEFAULT_SET_FACTOR = 0.5


@dataclass(frozen=True)
class LastSet:
    kg: Decimal | None
    reps: int | None
    side: Side | None


@dataclass(frozen=True)
class SetSuggestion:
    kg: Decimal | None
    reps: int | None


@dataclass(frozen=True)
class Suggestion:
    sets: list[SetSuggestion]
    reason: Reason


def default_increment(body_region: str, equipment: str) -> Decimal:
    """The weight step when neither the rule nor the user's settings say otherwise.

    Dumbbell +2 (the next pair up), kettlebell +4. Barbell and machine: +5 lower body, +2.5
    otherwise. Cable: +2.5 for any region. Everything else (body only, bands, other): 1.
    """
    equipment = equipment.strip().lower()
    if equipment == "dumbbell":
        return Decimal("2")
    if equipment in ("kettlebell", "kettlebells"):
        return Decimal("4")
    if equipment in ("barbell", "e-z curl bar", "machine"):
        return Decimal("5") if body_region == "lower" else Decimal("2.5")
    if equipment == "cable":
        return Decimal("2.5")
    return Decimal("1")


def deload_set_count(planned: int, set_factor: float) -> int:
    """Sets in a deload week: `ceil(planned x set_factor)`, at least 1."""
    return max(1, math.ceil(Decimal(planned) * Decimal(str(set_factor))))


def pain_holds(rule: ProgressionRule, last_max_pain: int | None) -> bool:
    """Whether last time's highest pain keeps the weight from going up."""
    return last_max_pain is not None and last_max_pain >= rule.hold_if_pain_at_least


def _planned_reps(planned: SetPrescription) -> int | None:
    return planned.target.min if isinstance(planned.target, RepsTarget) else None


def _hold(last: list[LastSet], count: int) -> list[SetSuggestion]:
    """Last values for `count` sets; sets beyond last time copy the final one."""
    return _extend([SetSuggestion(s.kg, s.reps) for s in last], count)


def suggest(
    rule: ProgressionRule,
    sets: list[SetPrescription],
    last: list[LastSet] | None,
    *,
    last_max_pain: int | None,
    step: Decimal,
    deload_week: bool,
    set_factor: float = DEFAULT_SET_FACTOR,
) -> Suggestion:
    """Suggest weight and reps for each planned set.

    `step` is the exercise's default increment (see `default_increment`); the rule's own
    `increment_kg` wins when it is set. `set_factor` is the plan's deload factor.
    """
    if not last:
        planned = [SetSuggestion(s.weight_kg, _planned_reps(s)) for s in sets]
        return Suggestion(planned, "no_history")

    if deload_week:
        count = deload_set_count(len(sets), set_factor)
        return Suggestion(_hold(last, count), "deload")

    held = _hold(last, len(sets) or len(last))
    if pain_holds(rule, last_max_pain):
        return Suggestion(held, "hold_pain")

    ranges = [s.target for s in sets]
    if rule.kind == "none" or not ranges or not all(isinstance(t, RepsTarget) for t in ranges):
        return Suggestion(held, "manual")

    def range_for(index: int) -> RepsTarget:
        target = ranges[min(index, len(ranges) - 1)]
        assert isinstance(target, RepsTarget)  # checked above
        return target

    # Only the sets still planned count: an extra set done last time must not block progress.
    used = last[: len(sets)]
    at_top = [s.reps is not None and s.reps >= range_for(i).max for i, s in enumerate(used)]
    is_weighted = any(s.kg is not None and s.kg > 0 for s in used)
    if all(at_top) and is_weighted:
        increment = rule.increment_kg if rule.increment_kg is not None else step
        raised = [
            # Unweighted sets (no weight, or 0) stay unweighted.
            SetSuggestion(s.kg + increment if s.kg else s.kg, range_for(i).min)
            for i, s in enumerate(used)
        ]
        return Suggestion(_extend(raised, len(held)), "increase")

    more = []
    for i, s in enumerate(last):
        target = range_for(i)
        reps = target.min if s.reps is None else min(s.reps + 1, target.max)
        more.append(SetSuggestion(s.kg, reps))
    return Suggestion(_extend(more, len(held)), "same_more_reps")


def _extend(suggested: list[SetSuggestion], count: int) -> list[SetSuggestion]:
    """Exactly `count` suggestions: cut extras, or repeat the final one."""
    result = suggested[:count]
    while len(result) < count:
        result.append(result[-1])
    return result
