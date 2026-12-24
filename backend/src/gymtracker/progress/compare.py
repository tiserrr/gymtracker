"""Compare (spec §6): a stretch of time against the one right before it.

Pure functions of the training log: the ranges are calendar days that end on `log.today`, which
is already the user's own day. Only workouts with a working set count.
"""

from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

from gymtracker.progress.bests import LoggedFact, marks
from gymtracker.progress.facts import SetFigures, Totals, logged_by_lift, totals_of
from gymtracker.progress.log import TrainingLog
from gymtracker.progress.periods import Period
from gymtracker.progress.plates import Units, in_units
from gymtracker.progress.trend import Result

Span = Literal["month", "4w", "12w", "1y"]

_WEEKS: dict[Span, int] = {"4w": 4, "12w": 12, "1y": 52}

# What measures a lift in a range: which figure of `SetFigures` it is, and its value.
Figure = tuple[str, Decimal]


class Range(BaseModel):
    first: date
    last: date


class Totals4(Totals):
    personal_bests: int


class LiftChange(BaseModel):
    slug: str
    name: str | None  # None when the library row is gone
    before: SetFigures
    now: SetFigures
    result: Result


class Comparison(BaseModel):
    now: Range
    before: Range
    totals_now: Totals4
    totals_before: Totals4
    lifts: list[LiftChange]  # done in both ranges, the largest relative change first
    went_up: int
    ready: bool  # both ranges have a workout
    since: date | None  # the first workout ever: a new account or only a pause


def ranges(span: Span, today: date) -> tuple[Range, Range]:
    """(now, before). "month" is the 1st to today against the same days of last month, to its
    last day if it is shorter. The others are weeks of seven days that end today, against as
    many right before."""
    if span == "month":
        first = today.replace(day=1)
        end = first - timedelta(days=1)  # of last month
        day = min(today.day, monthrange(end.year, end.month)[1])
        return Range(first=first, last=today), Range(
            first=end.replace(day=1), last=end.replace(day=day)
        )
    length = timedelta(weeks=_WEEKS[span])
    now = Range(first=today - length + timedelta(days=1), last=today)
    return now, Range(first=now.first - length, last=now.first - timedelta(days=1))


def _facts(log: TrainingLog, part: Range) -> list[LoggedFact]:
    sessions = log.within(Period(part.first, part.last))
    return [logged for session in sessions for logged in session.sets]


def _totals(log: TrainingLog, facts: list[LoggedFact]) -> Totals4:
    return Totals4(
        **dict(totals_of(facts)),
        personal_bests=sum(logged.fact.id in log.records for logged in facts),
    )


def figure_of(lift: list[LoggedFact]) -> Figure | None:
    """The heaviest weight on the weaker side, None if a side has none. A lift never weighted in
    the range has its most reps, else longest time, else farthest, of either side, as records
    count them."""
    found = marks([logged.fact for logged in lift])
    if found.left_kg is not None or found.right_kg is not None:
        return None if found.best_kg is None else ("kg", found.best_kg)
    for kind, value in (("reps", found.reps), ("seconds", found.seconds), ("meters", found.meters)):
        if value is not None:
            return kind, Decimal(value)
    return None


def as_figures(figure: Figure) -> SetFigures:
    kind, value = figure
    return SetFigures.model_validate(
        {"kg": None, "reps": None, "seconds": None, "meters": None, kind: value}
    )


def _change(old: Figure, new: Figure, units: Units) -> Decimal:
    """How much a lift's figure grew, as a share of the old one; 0 when the app shows both as the
    same. 100 kg and 220.5 lb are 17 g apart, and read 220.5 lb both."""
    kind, before = old
    now = new[1]
    if kind == "kg" and in_units(before, units) == in_units(now, units):
        return Decimal(0)
    return (now - before) / before  # a figure is above 0 (`marks`)


def _lift_changes(
    log: TrainingLog, before: list[LoggedFact], now: list[LoggedFact]
) -> list[LiftChange]:
    earlier = logged_by_lift(before)
    found: list[tuple[Decimal, LiftChange]] = []
    for slug, sets in logged_by_lift(now).items():
        old, new = figure_of(earlier.get(slug, [])), figure_of(sets)
        # Ten reps against ten kilograms cannot be compared.
        if old is None or new is None or old[0] != new[0]:
            continue
        change = _change(old, new, log.units)
        lift = LiftChange(
            slug=slug,
            name=log.lifts[slug].name,
            before=as_figures(old),
            now=as_figures(new),
            result="better" if change > 0 else "less" if change < 0 else "same",
        )
        found.append((change, lift))
    found.sort(key=lambda pair: (-pair[0], pair[1].slug))
    return [lift for _, lift in found]


def compare_view(log: TrainingLog, span: Span) -> Comparison:
    now, before = ranges(span, log.today)
    facts_now, facts_before = _facts(log, now), _facts(log, before)
    lifts = _lift_changes(log, facts_before, facts_now)
    return Comparison(
        now=now,
        before=before,
        totals_now=_totals(log, facts_now),
        totals_before=_totals(log, facts_before),
        lifts=lifts,
        went_up=sum(lift.result == "better" for lift in lifts),
        ready=bool(facts_now and facts_before),
        since=next((session.day for session in log.sessions if session.sets), None),
    )
