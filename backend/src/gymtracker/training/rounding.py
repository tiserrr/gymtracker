"""Rounding weights to what the gym can actually load.

Every user has a smallest weight step per kind of equipment (settings). A suggested weight is
rounded to the nearest step; exactly halfway goes up. All weights are Decimal kilograms, so
22.5 stays 22.5 and never becomes 22.499999.
"""

from decimal import ROUND_HALF_UP, Decimal

from gymtracker.users.settings_routes import Increments


def round_to_increment(kg: Decimal, step: Decimal) -> Decimal:
    """The multiple of `step` nearest to `kg`, halves up. A step of 0 or less changes nothing."""
    if step <= 0:
        return kg
    return (kg / step).quantize(Decimal(1), rounding=ROUND_HALF_UP) * step


def increment_for(equipment: str, increments: Increments) -> Decimal:
    """The user's weight step for an exercise's equipment, e.g. "barbell" -> barbell step.

    Dataset names are mapped onto the six settings fields; anything else (body only, bands,
    foam roll, ...) uses `other`.
    """
    name = equipment.strip().lower()
    if name in ("barbell", "e-z curl bar"):
        step = increments.barbell
    elif name == "dumbbell":
        step = increments.dumbbell
    elif name == "machine":
        step = increments.machine
    elif name == "cable":
        step = increments.cable
    elif name in ("kettlebell", "kettlebells"):
        step = increments.kettlebell
    else:
        step = increments.other
    return Decimal(str(step))
