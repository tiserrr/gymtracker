"""Achievement plates (ADR 0005): round weights reached on a lift, workouts done, weight lifted.

Pure functions, nothing stored. The phone has the same rules in `lib/plates.ts`; both run
`fixtures/plate-cases.json`. Weights in `won` and `Goal` are in the user's unit, rounded as the
app shows them (`toDisplay` in `lib/units.ts`): kg to 3 decimals, lb to 1.
"""

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal
from itertools import count, takewhile
from typing import Literal

from gymtracker.progress.bests import LoggedFact, Marks, best_after_sessions
from gymtracker.training.rounding import KG_PER_LB

Units = Literal["kg", "lb"]
Family = Literal["weight", "workouts", "lifted"]

# Equipment (dataset names, lower case) that has no weight plates, even with a weight logged.
_NO_PLATES = {"body only", "bands", "foam roll", "medicine ball", "exercise ball"}
_DUMBBELLS = {"dumbbell", "kettlebell", "kettlebells"}

# Workouts done: these, then every 50. Weight lifted, in tonnes: these, then every 100.
_FIRST_MILESTONES = {"workouts": (1, 5, 10, 25, 50, 100), "lifted": (10, 25, 50, 100)}
_THEN_EVERY = {"workouts": 50, "lifted": 100}


@dataclass(frozen=True)
class Goal:
    """The next plate of a family: where it is, where the road to it began, and how far along."""

    family: Family
    next: Decimal
    base: Decimal
    now: Decimal
    fraction: float  # (now - base) / (next - base), cut to 4 decimals
    to_go: Decimal


def _every(step: int) -> Callable[[Decimal], Decimal]:
    return lambda value: (value // step) * step + step


def _dumbbell_kg(value: Decimal) -> Decimal:
    """Every 2 kg up to 10, then every 5."""
    return _every(2)(value) if value < 10 else _every(5)(value)


def _dumbbell_lb(value: Decimal) -> Decimal:
    """Every 5 lb up to 25, then every 10 (35, 45, ...)."""
    return _every(5)(value) if value < 25 else 25 + _every(10)(value - 25)


def ladder(equipment: str, units: Units) -> Callable[[Decimal], Decimal] | None:
    """The function giving the next plate above a value, or None for equipment without plates."""
    name = equipment.strip().lower()
    if name in _NO_PLATES:
        return None
    if name in _DUMBBELLS:
        return _dumbbell_kg if units == "kg" else _dumbbell_lb
    return _every(10) if units == "kg" else _every(20)


def in_units(kg: Decimal, units: Units) -> Decimal:
    """A weight in the unit the user sees, rounded as the app shows it."""
    if units == "kg":
        return kg.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
    return (kg / KG_PER_LB).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)


def lifted(volume_kg: Decimal, units: Units) -> Decimal:
    """Total weight lifted as the plates count it: tonnes, or tons of 2000 lb (3 decimals)."""
    tons = volume_kg / 1000 if units == "kg" else volume_kg / KG_PER_LB / 2000
    return tons.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def won(start: Decimal, best: Decimal, equipment: str, units: Units) -> list[Decimal]:
    """The plates above `start` that `best` has reached, lowest first."""
    next_plate = ladder(equipment, units)
    if next_plate is None:
        return []
    plates = []
    plate = next_plate(start)
    while plate <= best:
        plates.append(plate)
        plate = next_plate(plate)
    return plates


def _fraction(now: Decimal, base: Decimal, goal: Decimal) -> float:
    return float(((now - base) / (goal - base)).quantize(Decimal("0.0001"), rounding=ROUND_DOWN))


def weight_goal(m: Marks, equipment: str, units: Units) -> Goal | None:
    """The next weight plate of a lift, or None without plates for it or without a start."""
    next_plate = ladder(equipment, units)
    if next_plate is None or m.start_kg is None or m.best_kg is None:
        return None
    start, best = in_units(m.start_kg, units), in_units(m.best_kg, units)
    base = max([start, *won(start, best, equipment, units)])
    goal = next_plate(best)
    return Goal("weight", goal, base, best, _fraction(best, base, goal), goal - best)


def _milestones(family: Family) -> Iterator[Decimal]:
    if family == "weight":
        raise ValueError("the weight family has plates per lift, not milestones")
    first = _FIRST_MILESTONES[family]
    yield from (Decimal(n) for n in first)
    yield from (Decimal(first[-1] + n * _THEN_EVERY[family]) for n in count(1))


def milestones_won(family: Family, value: Decimal) -> list[Decimal]:
    """The milestones of `workouts` or `lifted` that `value` has reached."""
    return list(takewhile(lambda milestone: milestone <= value, _milestones(family)))


def milestone_goal(family: Family, value: Decimal) -> Goal:
    """The next milestone above `value`; the road starts at the last one won, or at 0."""
    goal = next(milestone for milestone in _milestones(family) if milestone > value)
    base = max([Decimal(0), *milestones_won(family, value)])
    return Goal(family, goal, base, value, _fraction(value, base, goal), goal - value)


# --- The day each plate was won (ADR 0005 row 19) ------------------------------------------


def won_days(
    facts: Sequence[LoggedFact], equipment: str, units: Units
) -> list[tuple[Decimal, date]]:
    """The weight plates of one lift, lowest first, each with the day the best first reached it.

    `facts` are that lift's, oldest session first.
    """
    days = list({logged.fact.session: logged.day for logged in facts}.values())
    bests = best_after_sessions([logged.fact for logged in facts])
    start: Decimal | None = None
    found: list[tuple[Decimal, date]] = []
    for day, best_kg in zip(days, bests, strict=True):
        if best_kg is None:
            continue
        best = in_units(best_kg, units)
        if start is None:
            start = best
        # The best never falls, so the plates already found are the first of those won now.
        found += [(plate, day) for plate in won(start, best, equipment, units)[len(found) :]]
    return found


def milestone_days(
    sessions: Sequence[tuple[date, Decimal]],
    family: Literal["workouts", "lifted"],
    units: Units,
) -> list[tuple[Decimal, date]]:
    """The workouts or weight-lifted milestones, lowest first, each with the day it was passed.

    `sessions` holds (day, kg lifted) of every finished session with a working set, oldest
    first (a mobility-only session counts: timed sets are working sets).
    """
    volume_kg = Decimal(0)
    found: list[tuple[Decimal, date]] = []
    for count_so_far, (day, session_kg) in enumerate(sessions, start=1):
        volume_kg += session_kg
        value = Decimal(count_so_far) if family == "workouts" else lifted(volume_kg, units)
        found += [(n, day) for n in milestones_won(family, value)[len(found) :]]
    return found
