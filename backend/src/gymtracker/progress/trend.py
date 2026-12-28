"""Strength over time (spec §6, Definitions): what Strength and an exercise's page show.

Pure functions of the training log, a period and a lift: nothing here reads the database or the
clock. Weights are kilograms; only the plate goal and the pace are in the user's unit, so that
they equal Today.

Two kinds of figure. Numbers that measure a lift (estimated max, heaviest) take the
weaker side of a one-sided lift, as plates do. "Better, same or less" and the best set shown for
it take the best set of the whole session, as Finish does.
"""

from collections.abc import Sequence
from datetime import date, timedelta
from decimal import Decimal
from fractions import Fraction
from math import ceil
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from gymtracker.exercises.models import Exercise
from gymtracker.progress.bests import LoggedFact, SetFact, best_after_sessions, marks
from gymtracker.progress.facts import (
    SetFigures,
    best_figures,
    best_key,
    best_set,
    estimate_of,
    figures_of,
    logged_by_lift,
    lower_side,
    sessions_of,
    totals_of,
)
from gymtracker.progress.goals import LiftGoal
from gymtracker.progress.held import Held
from gymtracker.progress.log import LoggedSession, TrainingLog
from gymtracker.progress.periods import Period, monday
from gymtracker.progress.plates import in_units, weight_goal
from gymtracker.progress.queries import ExerciseSeries, exercise_series

Result = Literal["first", "better", "same", "less"]

MAIN_LIFTS = 4
NEEDED = 6  # sessions of every main lift before there is a percent
EDGE = 3  # sessions averaged at each end
IMPROVED = 6
BARS = 6  # results in a lift's row
REP_COUNTS = (1, 3, 5, 6, 8, 10, 12, 15, 20)  # "n reps or more"
PACE_SESSIONS = 8
PACE_AT_LEAST = 4
PACE_WEEKS = 52

# One lift: its sessions, oldest first, each with its sets in the order done.
_Sessions = list[list[LoggedFact]]


class WeekPercent(BaseModel):
    week: date  # a Monday
    percent: float


class StrengthLine(BaseModel):
    percent: float | None
    lifts: list[str]  # the main lifts
    points: list[WeekPercent]  # empty while `percent` is None
    sessions_missing: int  # 0 when `percent` is there


class Improved(BaseModel):
    slug: str
    name: str | None  # None when the library row is gone, here and below
    percent: float
    first: SetFigures
    now: SetFigures


class FirstLatest(BaseModel):
    slug: str
    name: str | None
    first: SetFigures
    now: SetFigures
    sessions: int
    result: Result  # the latest against the first


class LiftRow(BaseModel):
    slug: str
    name: str | None
    best: SetFigures  # of the period
    results: list[Result]  # each session against the one before; the last 6, oldest first


class Strength(BaseModel):
    line: StrengthLine
    improved: list[Improved]
    first_latest: list[FirstLatest]
    lifts: list[LiftRow]
    summary_lift: str | None  # the lift of the sections under the overall line
    workouts: int  # finished workouts with a working set, over the whole history
    since: date | None  # the first day of the period that a main lift (else any) was trained


class RepBest(BaseModel):
    reps: int
    kg: Decimal
    day: date  # the first day the weight was reached at this count


class Pace(BaseModel):
    weeks: int


class ExerciseProgress(ExerciseSeries):
    rep_bests: list[RepBest]
    held: Held | None  # why the weight is not to go up; then no goal and no pace
    goal: LiftGoal | None  # the next plate, from the whole history
    pace_weeks: int | None
    results: list[Result]  # one for each of `sessions`
    records_count: int  # personal-best sets
    best: SetFigures | None  # the lift's best of the whole history
    has_plate: bool  # the lift has a next weight plate, shown or held back


# --- Sets and sessions --------------------------------------------------------------------


def _key(fact: SetFact) -> tuple[int, Decimal, int, int, int]:
    return best_key(figures_of(fact))


def compare(now: SetFact, before: SetFact) -> Result:
    new, old = _key(now), _key(before)
    return "better" if new > old else "less" if new < old else "same"


def _values(sessions: _Sessions) -> list[tuple[date, Decimal, SetFact]]:
    """(day, estimated max, set) of the sessions that have one, oldest first."""
    found = []
    for session in sessions:
        if value := lower_side([logged.fact for logged in session]):
            found.append((session[0].day, *value))
    return found


def _by_lift(sessions: Sequence[LoggedSession]) -> dict[str, _Sessions]:
    facts = (logged for session in sessions for logged in session.sets)
    return {slug: sessions_of(sets) for slug, sets in logged_by_lift(facts).items()}


def _most_sets_first(lifts: dict[str, _Sessions]) -> list[str]:
    """Slugs by working sets (the two halves of a one-sided set are one); ties by slug."""
    counts = {
        slug: totals_of([logged for session in sessions for logged in session]).sets
        for slug, sessions in lifts.items()
    }
    return sorted(counts, key=lambda slug: (-counts[slug], slug))


def heaviest_per_session(
    sessions: Sequence[LoggedSession], slug: str
) -> list[tuple[date, Decimal]]:
    """(day, kg) of the lift's heaviest weight in each session, on the weaker side. Sessions
    without one (no weight, or one side only) are left out."""
    found = []
    for session in sessions:
        kg = marks([x.fact for x in session.sets if x.fact.slug == slug]).best_kg
        if kg is not None:
            found.append((session.day, kg))
    return found


# --- Strength -----------------------------------------------------------------------------


def main_lifts(log: TrainingLog, p: Period) -> list[str]:
    """The four weighted lifts with the most working sets in the period."""
    lifts = _by_lift(log.within(p))
    weighted = {
        slug: sessions
        for slug, sessions in lifts.items()
        if any(estimate_of(logged.fact) is not None for session in sessions for logged in session)
    }
    return _most_sets_first(weighted)[:MAIN_LIFTS]


def percent_change(first: Decimal, now: Decimal) -> Decimal:
    """In percent. `first` is above 0 (`lower_side`)."""
    return (now - first) * 100 / first


def _mean(values: Sequence[Decimal]) -> Decimal:
    return sum(values, Decimal(0)) / len(values)


def _percent(lifts: Sequence[Sequence[Decimal]]) -> float:
    """The mean over the lifts of their last three values against their first three."""
    changes = [percent_change(_mean(values[:EDGE]), _mean(values[-EDGE:])) for values in lifts]
    return float(_mean(changes))


def strength(log: TrainingLog, p: Period) -> StrengthLine:
    lifts = _by_lift(log.within(p))
    main = main_lifts(log, p)
    values = [[(day, value) for day, value, _ in _values(lifts[slug])] for slug in main]
    fewest = min((len(lift) for lift in values), default=0)
    if fewest < NEEDED:
        return StrengthLine(percent=None, lifts=main, points=[], sessions_missing=NEEDED - fewest)

    points = []
    for week in sorted({monday(day) for lift in values for day, _ in lift}):
        end = week + timedelta(days=7)
        so_far = [[value for day, value in lift if day < end] for lift in values]
        if all(len(lift) >= EDGE for lift in so_far):
            points.append(WeekPercent(week=week, percent=_percent(so_far)))
    return StrengthLine(
        percent=_percent([[value for _, value in lift] for lift in values]),
        lifts=main,
        points=points,
        sessions_missing=0,
    )


def _name(log: TrainingLog, slug: str) -> str | None:
    return log.lifts[slug].name


def most_improved(log: TrainingLog, p: Period) -> list[Improved]:
    """The lifts whose estimated max rose from the first to the latest session, most first."""
    found = []
    for slug, sessions in _by_lift(log.within(p)).items():
        values = _values(sessions)
        if len(values) < 2:
            continue
        (_, before, first), (_, after, now) = values[0], values[-1]
        if after > before:
            found.append(
                Improved(
                    slug=slug,
                    name=_name(log, slug),
                    percent=float(percent_change(before, after)),
                    first=figures_of(first),
                    now=figures_of(now),
                )
            )
    found.sort(key=lambda lift: (-lift.percent, lift.slug))
    return found[:IMPROVED]


def _best_of(sets: Sequence[LoggedFact]) -> SetFact:
    best = best_set([logged.fact for logged in sets])
    assert best is not None  # a session of a lift has a set
    return best


def first_latest(log: TrainingLog, p: Period) -> list[FirstLatest]:
    """The first and the latest session of each lift within the period."""
    lifts = _by_lift(log.within(p))
    rows = []
    for slug in _most_sets_first(lifts):
        sessions = lifts[slug]
        first, now = _best_of(sessions[0]), _best_of(sessions[-1])
        rows.append(
            FirstLatest(
                slug=slug,
                name=_name(log, slug),
                first=figures_of(first),
                now=figures_of(now),
                sessions=len(sessions),
                result="first" if len(sessions) == 1 else compare(now, first),
            )
        )
    return rows


def _results(sessions: _Sessions, wanted: set[UUID]) -> list[Result]:
    """Each wanted session against the one before it. `sessions` is the lift's whole history,
    so only its very first session is "first"."""
    found: list[Result] = []
    before: SetFact | None = None
    for session in sessions:
        best = _best_of(session)
        if session[0].session_id in wanted:
            found.append("first" if before is None else compare(best, before))
        before = best
    return found


def lift_rows(log: TrainingLog, p: Period) -> list[LiftRow]:
    """Every lift trained in the period, most working sets first."""
    history = _by_lift(log.sessions)
    wanted = {session.id for session in log.within(p)}
    lifts = _by_lift(log.within(p))
    return [
        LiftRow(
            slug=slug,
            name=_name(log, slug),
            best=figures_of(_best_of([logged for session in lifts[slug] for logged in session])),
            results=_results(history[slug], wanted)[-BARS:],
        )
        for slug in _most_sets_first(lifts)
    ]


def _since(log: TrainingLog, p: Period, main: Sequence[str]) -> date | None:
    days = (
        session.day
        for session in log.within(p)
        for logged in session.sets
        if not main or logged.fact.slug in main
    )
    return next(days, None)


def strength_view(log: TrainingLog, p: Period) -> Strength:
    line = strength(log, p)
    return Strength(
        line=line,
        improved=most_improved(log, p),
        first_latest=first_latest(log, p),
        lifts=lift_rows(log, p),
        summary_lift=line.lifts[0] if line.lifts else None,
        workouts=sum(1 for session in log.sessions if session.sets),
        since=_since(log, p, line.lifts),
    )


# --- One lift -----------------------------------------------------------------------------


def rep_bests(log: TrainingLog, slug: str, p: Period) -> list[RepBest]:
    """The heaviest weight lifted for each rep count or more, on the weaker side. A row is left
    out if a higher count has the same weight."""
    facts = [x for session in _by_lift(log.within(p)).get(slug, []) for x in session]
    rows: list[RepBest] = []
    for count in REP_COUNTS:
        enough = [x for x in facts if x.fact.reps is not None and x.fact.reps >= count]
        sets = [x.fact for x in enough]
        kg = marks(sets).best_kg
        if kg is None:
            continue
        # The best never falls, so the first session that had it is where it was reached.
        days = [session[0].day for session in sessions_of(enough)]
        day = days[best_after_sessions(sets).index(kg)]
        if rows and rows[-1].kg == kg:
            rows.pop()
        rows.append(RepBest(reps=count, kg=kg, day=day))
    return rows


def pace(points: Sequence[tuple[date, Decimal]], goal: Decimal) -> Pace | None:
    """Weeks to `goal` at the slope of the last eight (day, heaviest) points, oldest first: a
    least-squares line, at least four points on two days. None when level, falling or over a
    year. The gap is from the best of those same points."""
    recent = points[-PACE_SESSIONS:]
    if len(recent) < PACE_AT_LEAST or len({day for day, _ in recent}) < 2:
        return None
    # Fractions, so that a whole number of weeks is not pushed up by a rounding error.
    days = [Fraction(day.toordinal()) for day, _ in recent]
    weights = [Fraction(kg) for _, kg in recent]
    mean_day, mean_kg = sum(days) / len(days), sum(weights) / len(weights)
    slope = sum(
        (day - mean_day) * (kg - mean_kg) for day, kg in zip(days, weights, strict=True)
    ) / sum((day - mean_day) ** 2 for day in days)
    gap = Fraction(goal) - max(weights)
    if slope <= 0 or gap <= 0:
        return None
    weeks = ceil(gap / (slope * 7))
    return Pace(weeks=weeks) if weeks <= PACE_WEEKS else None


def next_plate_of(
    log: TrainingLog, slug: str, history: Sequence[LoggedFact] | None = None
) -> LiftGoal | None:
    """The lift's next plate, held or not, as Today works it out from the whole history. None
    for a lift never done, without plates or without a start. A caller that has the lift's
    `history` passes it, so the log is not searched again for each lift."""
    if history is None:
        history = [x for s in log.sessions for x in s.sets if x.fact.slug == slug]
    if not history:
        return None
    lift = log.lifts[slug]
    goal = weight_goal(marks([x.fact for x in history]), lift.equipment, log.units)
    return LiftGoal.of(goal, slug, lift.name) if goal else None


def goal_and_pace(
    log: TrainingLog, slug: str, plate: LiftGoal | None
) -> tuple[LiftGoal | None, int | None]:
    """What the app sets the person to reach: the lift's next `plate` and the weeks to it at the
    recent pace, from the whole history. Neither for a held lift."""
    if plate is None or slug in log.held:
        return None, None
    points = [
        (day, in_units(kg, log.units)) for day, kg in heaviest_per_session(log.sessions, slug)
    ]
    found = pace(points, plate.next)
    return plate, found.weeks if found else None


def _best_of_lift(log: TrainingLog, slug: str) -> SetFigures | None:
    """A weighted lift's best is its weight (ADR 0005: the weaker side's for a one-sided lift);
    without one, and until both sides are logged, its best set."""
    facts = [x.fact for session in log.sessions for x in session.sets if x.fact.slug == slug]
    kg = marks(facts).best_kg
    if kg is not None:
        return SetFigures(kg=kg, reps=None, seconds=None, meters=None)
    return best_figures(figures_of(fact) for fact in facts)


def exercise_page(
    log: TrainingLog, slug: str, p: Period, series: ExerciseSeries
) -> ExerciseProgress:
    """`series` and the figures worked out from the log. Rep bests, results and the records
    counted follow the period; the goal and the pace always use the whole history."""
    plate = next_plate_of(log, slug)
    goal, pace_weeks = goal_and_pace(log, slug, plate)
    return ExerciseProgress(
        **dict(series),
        rep_bests=rep_bests(log, slug, p),
        held=log.held.get(slug),
        goal=goal,
        pace_weeks=pace_weeks,
        results=_results(_by_lift(log.sessions).get(slug, []), {x.id for x in log.within(p)}),
        records_count=sum(
            logged.fact.id in log.records
            for session in _by_lift(log.within(p)).get(slug, [])
            for logged in session
        ),
        best=_best_of_lift(log, slug),
        has_plate=plate is not None,
    )


def lift_progress(
    log: TrainingLog, slug: str, exercise: Exercise | None, p: Period
) -> ExerciseProgress:
    """Everything about one lift. `exercise` is its library row (`queries.known_exercise`). As in
    `TrainingLog.within`, a period without a first day cuts nothing."""
    first, last = (None, None) if p.first is None else (p.first, p.last)
    logged = [x for session in log.sessions for x in session.sets if x.fact.slug == slug]
    series = exercise_series(logged, exercise, log.records, first, last)
    return exercise_page(log, slug, p, series)
