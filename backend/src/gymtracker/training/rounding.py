"""Rounding weights to what the gym can actually load.

Every user has a smallest weight step per kind of equipment (settings). A suggested weight is
rounded to the nearest step; exactly halfway goes up. All weights are Decimal kilograms, so
22.5 stays 22.5 and never becomes 22.499999.

A pound user loads pound plates, so their weights are rounded in pounds and converted back:
135 lb + a step must land on 140 lb, not on a kilogram step that shows as 137.8 lb. The pound
step is the one the phone's +/- buttons use (`stepFor` in `frontend/src/lib/units.ts`).
"""

from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from gymtracker.users.settings_routes import Increments


def round_to_increment(kg: Decimal, step: Decimal) -> Decimal:
    """The multiple of `step` nearest to `kg`, halves up. A step of 0 or less changes nothing."""
    if step <= 0:
        return kg
    return (kg / step).quantize(Decimal(1), rounding=ROUND_HALF_UP) * step


Units = Literal["kg", "lb"]
KG_PER_LB = Decimal("0.45359237")  # exact by definition (international pound, 1959)
KG_PLACES = Decimal("0.001")  # weights are stored in kg with 3 decimals


def pound_step(step_kg: Decimal) -> Decimal:
    """The pound step for a kg step: plate-sized steps (2.5 kg and up) are 5 lb, others 2.5 lb.

    Pound equipment comes in its own sizes, so the class of step is mapped, not converted.
    """
    return Decimal(5) if step_kg >= Decimal("2.5") else Decimal("2.5")


def _from_pounds(lb: Decimal) -> Decimal:
    return (lb * KG_PER_LB).quantize(KG_PLACES, rounding=ROUND_HALF_UP)


def round_for_user(kg: Decimal, step_kg: Decimal, units: Units) -> Decimal:
    """`kg` rounded to the user's step in the unit they load: kg as before, pounds via lb."""
    if units == "kg":
        return round_to_increment(kg, step_kg)
    return _from_pounds(round_to_increment(kg / KG_PER_LB, pound_step(step_kg)))


def one_step_below(kg: Decimal, step_kg: Decimal, units: Units) -> Decimal:
    """`kg` less one of the user's steps (5 lb = 2.268 kg for a pound user on a barbell)."""
    if units == "kg":
        return kg - step_kg
    return _from_pounds(kg / KG_PER_LB - pound_step(step_kg))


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
