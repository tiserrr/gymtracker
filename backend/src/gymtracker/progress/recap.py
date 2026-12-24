"""Records and the month page (spec §6): what was won, and what each past month held.

Pure functions of the training log, worked out when opened and never stored. A month is past
when it is before the month of `log.today`; only workouts with a working set count.
"""

from collections import defaultdict
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel

from gymtracker.progress.bests import (
    LoggedFact,
    Marks,
    SetFact,
    best_after_sessions,
    marks,
)
from gymtracker.progress.compare import as_figures, figure_of
from gymtracker.progress.facts import (
    SetFigures,
    Totals,
    figures_of,
    logged_by_lift,
    lower_side,
    sessions_of,
    totals_of,
)
from gymtracker.progress.log import LoggedSession, TrainingLog
from gymtracker.progress.periods import monday
from gymtracker.progress.plates_view import all_plates, month_of
from gymtracker.progress.today_board import WonPlate
from gymtracker.progress.trend import Improved, percent_change
from gymtracker.progress.wall import WallStack, wall_stack

IMPROVED = 4
WEEKDAY_NEEDS = 3  # workouts on a day before it can be the strongest


class RecordRow(BaseModel):
    slug: str
    name: str | None  # None when the library row is gone
    figures: SetFigures
    day: date
    session_id: UUID


class DayVolume(BaseModel):
    session_id: UUID
    day: date
    volume_kg: Decimal


class WeekSets(BaseModel):
    week: date  # a Monday
    sets: int


class Highlights(BaseModel):
    heaviest_day: DayVolume | None  # the workout with the most weight
    most_sets_week: WeekSets | None
    strongest_weekday: int | None  # 0 is Monday


class MonthLine(BaseModel):
    month: str  # "2026-11"
    workouts: int
    volume_kg: Decimal
    plates: int


class RecordsView(BaseModel):
    records: list[RecordRow]  # newest first
    highlights: Highlights
    months: list[MonthLine]  # newest first


class HeaviestWorkout(BaseModel):
    session_id: UUID
    day: date
    workout_name: str
    volume_kg: Decimal
    sets: int


class MonthPage(BaseModel):
    month: str
    workouts: int
    sets: int
    volume_kg: Decimal
    plates: list[WonPlate]  # newest first
    stacks: list[WallStack]  # oldest first
    improved: list[Improved]  # against everything before the month, the largest percent first
    heaviest: HeaviestWorkout | None


def _facts(sessions: Sequence[LoggedSession]) -> list[LoggedFact]:
    return [logged for session in sessions for logged in session.sets]


def _set_by(fact: SetFact, before: Marks) -> SetFigures:
    """The one figure that set a record without weight: the first of reps, time and distance
    above the lift's best before it, the order in which `personal_bests` tries them."""
    measures = (
        ("reps", fact.reps, before.reps),
        ("seconds", fact.seconds, before.seconds),
        ("meters", fact.meters, before.meters),
    )
    return next(
        as_figures((kind, Decimal(value)))
        for kind, value, best in measures
        if value is not None and best is not None and value > best
    )


def _record_figures(
    logged: LoggedFact, lift: Sequence[LoggedFact], best_kg: Decimal | None
) -> SetFigures:
    """The record set's, unless it is heavier than what the lift's best went to (the weaker
    side of a one-sided lift): then that weight alone, as the reps were not done with it.
    `best_kg` is None for a record without weight."""
    fact = logged.fact
    if best_kg is None:
        return _set_by(fact, marks([x.fact for x in lift if x.fact.session < fact.session]))
    if best_kg == fact.kg:
        return figures_of(fact)
    return SetFigures(kg=best_kg, reps=None, seconds=None, meters=None)


def _records(log: TrainingLog) -> list[RecordRow]:
    lifts = logged_by_lift(_facts(log.sessions))
    bests = {
        slug: best_after_sessions([logged.fact for logged in sets]) for slug, sets in lifts.items()
    }
    rows = [
        RecordRow(
            slug=logged.fact.slug,
            name=log.lifts[logged.fact.slug].name,
            figures=_record_figures(
                logged, lifts[logged.fact.slug], bests[logged.fact.slug][logged.fact.session]
            ),
            day=session.day,
            session_id=session.id,
        )
        for session in log.sessions
        for logged in session.sets
        if logged.fact.id in log.records
    ]
    return rows[::-1]


def _heaviest(sessions: Sequence[LoggedSession]) -> tuple[LoggedSession, Totals] | None:
    """The workout with the most weight, the earlier of equals. None if none had weight."""
    found = [(session, totals_of(session.sets)) for session in sessions]
    best = max(found, key=lambda pair: pair[1].volume_kg, default=None)
    return best if best and best[1].volume_kg else None


def _most_sets_week(sessions: Sequence[LoggedSession]) -> WeekSets | None:
    sets: defaultdict[date, int] = defaultdict(int)
    for session in sessions:  # oldest first, so `max` keeps the earlier of equal weeks
        sets[monday(session.day)] += totals_of(session.sets).sets
    best = max(sets.items(), key=lambda row: row[1], default=None)
    return WeekSets(week=best[0], sets=best[1]) if best else None


def _strongest_weekday(sessions: Sequence[LoggedSession]) -> int | None:
    """The day with the highest average weight per workout, the earlier of equals."""
    volumes: defaultdict[int, list[Decimal]] = defaultdict(list)
    for session in sessions:
        volumes[session.weekday].append(totals_of(session.sets).volume_kg)
    averages = {
        weekday: sum(found, Decimal(0)) / len(found)
        for weekday, found in sorted(volumes.items())
        if len(found) >= WEEKDAY_NEEDS
    }
    best = max(averages, key=averages.__getitem__, default=None)
    return best if best is not None and averages[best] else None


def _highlights(sessions: Sequence[LoggedSession]) -> Highlights:
    heaviest = _heaviest(sessions)
    return Highlights(
        heaviest_day=DayVolume(
            session_id=heaviest[0].id, day=heaviest[0].day, volume_kg=heaviest[1].volume_kg
        )
        if heaviest
        else None,
        most_sets_week=_most_sets_week(sessions),
        strongest_weekday=_strongest_weekday(sessions),
    )


def _past_months(log: TrainingLog) -> dict[str, list[LoggedSession]]:
    """The workouts of each month that has a page, oldest first."""
    current = month_of(log.today)
    months: dict[str, list[LoggedSession]] = {}
    for session in log.sessions:
        if session.sets and (month := month_of(session.day)) < current:
            months.setdefault(month, []).append(session)
    return months


def records_view(log: TrainingLog) -> RecordsView:
    plates = [month_of(plate.won_on) for plate in all_plates(log)]
    months = []
    for month, sessions in reversed(_past_months(log).items()):
        totals = totals_of(_facts(sessions))
        months.append(
            MonthLine(
                month=month,
                workouts=totals.workouts,
                volume_kg=totals.volume_kg,
                plates=plates.count(month),
            )
        )
    return RecordsView(
        records=_records(log),
        highlights=_highlights([session for session in log.sessions if session.sets]),
        months=months,
    )


def _best_estimate(lift: Sequence[LoggedFact]) -> tuple[Decimal, SetFact] | None:
    """The highest estimated max of any of the lift's sessions, and the set that gave it."""
    found = [
        value
        for session in sessions_of(lift)
        if (value := lower_side([logged.fact for logged in session]))
    ]
    return max(found, key=lambda value: value[0], default=None)


def _improved(
    log: TrainingLog, before: Sequence[LoggedFact], inside: Sequence[LoggedFact]
) -> list[Improved]:
    """The lifts that did better in the month than ever before it: by estimated max, or for a
    lift without weight by what Compare shows for it."""
    earlier = logged_by_lift(before)
    found = []
    for slug, sets in logged_by_lift(inside).items():
        then = earlier.get(slug, [])
        old, new = _best_estimate(then), _best_estimate(sets)
        if old and new:
            was, value = old[0], new[0]
            first, now = figures_of(old[1]), figures_of(new[1])
        else:
            a, b = figure_of(then), figure_of(sets)
            # Only lifts without weight go by their figure. One with weight but an estimate on
            # one side of the month's start only, or none at all, is left out.
            if a is None or b is None or a[0] != b[0] or a[0] == "kg":
                continue
            was, value = a[1], b[1]
            first, now = as_figures(a), as_figures(b)
        if value > was:
            found.append(
                Improved(
                    slug=slug,
                    name=log.lifts[slug].name,
                    percent=float(percent_change(was, value)),
                    first=first,
                    now=now,
                )
            )
    found.sort(key=lambda lift: (-lift.percent, lift.slug))
    return found[:IMPROVED]


def month_page(log: TrainingLog, month: str) -> MonthPage | None:
    """None for a month without a page: not over yet, or without a workout."""
    sessions = _past_months(log).get(month)
    if sessions is None:
        return None
    facts = _facts(sessions)
    before = _facts([session for session in log.sessions if month_of(session.day) < month])
    totals = totals_of(facts)
    heaviest = _heaviest(sessions)
    return MonthPage(
        month=month,
        workouts=totals.workouts,
        sets=totals.sets,
        volume_kg=totals.volume_kg,
        plates=[plate for plate in all_plates(log) if month_of(plate.won_on) == month],
        stacks=[wall_stack(session, log.records) for session in sessions],
        improved=_improved(log, before, facts),
        heaviest=HeaviestWorkout(
            session_id=heaviest[0].id,
            day=heaviest[0].day,
            workout_name=heaviest[0].workout_name,
            volume_kg=heaviest[1].volume_kg,
            sets=heaviest[1].sets,
        )
        if heaviest
        else None,
    )
