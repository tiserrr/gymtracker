"""The Plates view (spec §6): the road to a lift's next plate, the collection, the plates of
each month and the other plates coming.

A pure function of the training log, a period and a lift: nothing here reads the database or
the clock. Plates and goals are in the user's unit, points are kilograms. A held lift keeps its
road, without a goal or a pace (spec §5.3).
"""

from collections import Counter
from collections.abc import Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

from gymtracker.progress.bests import LoggedFact, marks
from gymtracker.progress.facts import logged_by_lift, session_figures, totals_of
from gymtracker.progress.goals import LiftGoal
from gymtracker.progress.held import Held
from gymtracker.progress.log import TrainingLog
from gymtracker.progress.periods import Period
from gymtracker.progress.plates import ladder, lifted, milestone_goal
from gymtracker.progress.today_board import WonPlate, finished_sessions, plates_won
from gymtracker.progress.trend import goal_and_pace, next_plate_of

RECENT = timedelta(days=56)  # "trained in the last 8 weeks"


class Road(BaseModel):
    slug: str
    name: str | None  # None when the library row is gone
    last: WonPlate | None  # the highest plate won
    held: Held | None
    goal: LiftGoal | None  # None for a held lift
    next: Decimal  # the next plate and the lift's best, also when held
    now: Decimal
    far: Decimal  # the plate after the next one
    pace_weeks: int | None


class HeaviestPoint(BaseModel):
    day: date
    kg: Decimal
    record: bool  # a personal best was set in the session, and `kg` is the lift's best after it


class MonthCount(BaseModel):
    month: str  # "2026-11"
    count: int


# Why a chosen lift that was done has no road.
NoRoad = Literal["unweighted", "one_side"]


class PlatesView(BaseModel):
    road: Road | None
    no_road: NoRoad | None
    ladder: list[Decimal]  # the plates above the start, up to the next one
    points: list[HeaviestPoint]  # the road lift's sessions in the period
    plates: list[WonPlate]  # every plate won, newest first
    months: list[MonthCount]  # plates won in the period
    coming: list[LiftGoal]  # workouts, then weight lifted


def _sets(log: TrainingLog) -> list[LoggedFact]:
    return [x for session in log.sessions for x in session.sets]


def _closest_lift(log: TrainingLog) -> str | None:
    """The lift closest to its plate among those trained lately, else among all; the one
    logged first wins a tie, as on Today. Held lifts are passed over unless all are held."""
    plates = []  # (trained lately, next plate), in the order the lifts were first logged
    for slug, history in logged_by_lift(_sets(log)).items():
        if plate := next_plate_of(log, slug, history):
            plates.append((log.today - history[-1].day <= RECENT, plate))
    plates = [found for found in plates if found[1].slug not in log.held] or plates
    lately = [plate for recent, plate in plates if recent]
    closest = max(
        lately or [plate for _, plate in plates], key=lambda plate: plate.fraction, default=None
    )
    return closest.slug if closest else None


def _road(
    log: TrainingLog, slug: str, won: Sequence[WonPlate]
) -> tuple[Road | None, list[Decimal]]:
    """The road of one lift and its ladder; `won` holds every plate won."""
    plate = next_plate_of(log, slug)
    if plate is None:
        return None, []
    goal, pace_weeks = goal_and_pace(log, slug, plate)
    own = sorted((p for p in won if p.slug == slug), key=lambda p: p.value)
    next_plate = ladder(log.lifts[slug].equipment, log.units)
    assert next_plate is not None  # a lift with a goal has plates
    road = Road(
        slug=slug,
        name=log.lifts[slug].name,
        last=own[-1] if own else None,
        held=log.held.get(slug),
        goal=goal,
        next=plate.next,
        now=plate.now,
        far=next_plate(plate.next),
        pace_weeks=pace_weeks,
    )
    # Every plate between the start and the next one has been won.
    return road, [*(p.value for p in own), plate.next]


def _no_road(log: TrainingLog, slug: str) -> NoRoad | None:
    """Weight plates come with a weight on equipment that has them, once both sides of a
    one-sided lift have one. None for a lift never done."""
    history = [x.fact for x in _sets(log) if x.fact.slug == slug]
    if not history:
        return None
    found = marks(history)
    weighted = found.left_kg is not None or found.right_kg is not None
    if not weighted or ladder(log.lifts[slug].equipment, log.units) is None:
        return "unweighted"
    return "one_side"


def _points(log: TrainingLog, p: Period, slug: str) -> list[HeaviestPoint]:
    history = [x for x in _sets(log) if x.fact.slug == slug]
    figures = session_figures(history, log.records)
    return [
        HeaviestPoint(day=session.day, kg=found.heaviest_kg, record=found.best)
        for session in log.within(p)
        if (found := figures.get(session.id)) and found.heaviest_kg is not None
    ]


def month_of(day: date) -> str:
    return f"{day:%Y-%m}"


def _months(days: Sequence[date]) -> list[MonthCount]:
    """Plates per calendar month from the first with one to the last, empty ones as 0."""
    if not days:
        return []
    counts = Counter(month_of(day) for day in days)
    months = []
    month = min(days).replace(day=1)
    while month <= max(days):
        months.append(MonthCount(month=month_of(month), count=counts[month_of(month)]))
        month = (month + timedelta(days=31)).replace(day=1)  # the next first of a month
    return months


def _coming(log: TrainingLog) -> list[LiftGoal]:
    totals = totals_of(_sets(log))
    goals = [milestone_goal("workouts", Decimal(totals.workouts))]
    if totals.volume_kg:  # nothing lifted yet: no road to the first tonnes
        goals.append(milestone_goal("lifted", lifted(totals.volume_kg, log.units)))
    return [LiftGoal.of(goal) for goal in goals]


def all_plates(log: TrainingLog) -> list[WonPlate]:
    """Every plate won, newest first."""
    facts = _sets(log)
    return plates_won(
        logged_by_lift(facts),
        {lift.slug: lift.equipment for lift in log.lifts.values()},
        {lift.slug: lift.name for lift in log.lifts.values() if lift.name is not None},
        finished_sessions(facts),
        log.units,
    )


def plates_view(log: TrainingLog, p: Period, slug: str | None) -> PlatesView:
    """`slug` picks the road's lift. The period cuts only the points and the months."""
    plates = all_plates(log)
    slug = slug or _closest_lift(log)
    road, steps = _road(log, slug, plates) if slug else (None, [])
    days = {session.day for session in log.within(p)}
    return PlatesView(
        road=road,
        no_road=_no_road(log, slug) if slug and road is None else None,
        ladder=steps,
        points=_points(log, p, road.slug) if road else [],
        plates=plates,
        months=_months([plate.won_on for plate in plates if plate.won_on in days]),
        coming=_coming(log),
    )
