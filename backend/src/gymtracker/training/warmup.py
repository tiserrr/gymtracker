"""Warm-up sets: lighter sets before the first working set.

Each warm-up step is a percentage of the working weight (default one set of 10 at 40%). The
weight is rounded to the user's step, in their unit (pound users get pound steps), and is never
as heavy as the first working set: if it would be, it is pulled down to one step below it, and
dropped if that leaves nothing to lift. With no working weight yet (a first session with no
planned weight) the sets keep their reps and have no weight: the user types it.
Warm-ups are for preparation only; they never count towards records or volume (spec §9.4).
"""

from dataclasses import dataclass
from decimal import Decimal

from gymtracker.plans.document import WarmupConfig
from gymtracker.training.rounding import Units, one_step_below, round_for_user


@dataclass(frozen=True)
class WarmupSet:
    kg: Decimal | None
    reps: int


def compute_warmups(
    cfg: WarmupConfig,
    *,
    working_kg: Decimal | None,
    first_working_kg: Decimal | None,
    step: Decimal,
    units: Units = "kg",
) -> list[WarmupSet]:
    """The warm-up sets for one exercise. Empty when off or for an unweighted lift (0 kg)."""
    if not cfg.enabled:
        return []
    if working_kg is None:
        return [WarmupSet(kg=None, reps=warmup.reps) for warmup in cfg.sets]
    if working_kg <= 0:
        return []
    result: list[WarmupSet] = []
    for warmup in cfg.sets:
        kg = round_for_user(working_kg * warmup.percent / 100, step, units)
        if first_working_kg is not None and kg >= first_working_kg:
            kg = one_step_below(first_working_kg, step, units)
        if kg > 0:
            result.append(WarmupSet(kg=kg, reps=warmup.reps))
    return result
