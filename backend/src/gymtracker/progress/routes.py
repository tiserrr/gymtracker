"""Progress routes. Read-only, in the caller's row-level-security transaction."""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.deps import DbDep, NowDep
from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise
from gymtracker.plans.document import Id
from gymtracker.progress import (
    compare,
    plates_view,
    queries,
    recap,
    time_view,
    today_board,
    trend,
    wall,
)
from gymtracker.progress.compare import Comparison, Span
from gymtracker.progress.facts import logged_by_lift
from gymtracker.progress.log import load_log, load_section_times
from gymtracker.progress.periods import Period, PeriodKey
from gymtracker.progress.periods import period as period_of
from gymtracker.progress.plates_view import PlatesView
from gymtracker.progress.recap import MonthPage, RecordsView
from gymtracker.progress.time_view import TimeView
from gymtracker.progress.today_board import Board
from gymtracker.progress.trend import ExerciseProgress, Strength
from gymtracker.progress.wall import WallView

router = APIRouter(prefix="/progress", tags=["progress"])


async def _known_exercise(db: AsyncSession, slug: str) -> Exercise | None:
    """The library row of a lift the caller may ask about. None for a deleted custom exercise:
    it has no row, but the caller's sets keep its history visible. Any other slug without a
    row (also someone else's custom exercise) is 404 `exercise_not_found`."""
    exercise = await queries.find_exercise(db, slug)
    if exercise is None and not await queries.has_own_sets(db, slug):
        raise ApiError("exercise_not_found", 404)
    return exercise


@router.get("/strength")
async def strength(db: DbDep, at: NowDep, period: PeriodKey = "12w") -> Strength:
    """The Strength view over whole weeks, this one included: the percent line, what improved
    most, first against latest, and a row for every lift trained."""
    log = await load_log(db, at)
    return trend.strength_view(log, period_of(period, log.today))


@router.get("/wall")
async def wall_view(
    db: DbDep, at: NowDep, period: PeriodKey = "12w", slug: str | None = None
) -> WallView:
    """Every set of the period as a block, one stack per workout, with the weight lifted per
    week, sets per muscle and balance. `slug` only fills `lift_sets`; an unknown one is 404
    `exercise_not_found`."""
    if slug is not None:
        await _known_exercise(db, slug)
    log = await load_log(db, at)
    return wall.wall(log, period_of(period, log.today), slug)


@router.get("/plates")
async def plates(
    db: DbDep, at: NowDep, period: PeriodKey = "12w", slug: str | None = None
) -> PlatesView:
    """The road to a lift's next plate (without `slug`: the closest one that is not held),
    every plate won, the plates won each month of the period, and the next workouts and
    weight-lifted plates. An unknown `slug` is 404 `exercise_not_found`."""
    if slug is not None:
        await _known_exercise(db, slug)
    log = await load_log(db, at)
    return plates_view.plates_view(log, period_of(period, log.today), slug)


@router.get("/compare")
async def compare_periods(db: DbDep, at: NowDep, span: Span = "month") -> Comparison:
    """This month so far against the same days of last month, or `4w`, `12w` or `1y` against the
    same length before: the totals of both, and the heaviest set of every lift done in both."""
    return compare.compare_view(await load_log(db, at), span)


@router.get("/time")
async def time_spent(
    db: DbDep, at: NowDep, period: PeriodKey = "12w", like: UUID | None = None
) -> TimeView:
    """How long workouts take against their prediction, the usual length of each, the gaps
    between sets and where the minutes go. `like` (a workout's id) narrows all but `usual` and
    `total` to workouts of the same name; an id that is not the caller's workout is 200 with
    nothing else in it."""
    log = await load_log(db, at)
    sections = await load_section_times(db)
    return time_view.time_view(log, sections, period_of(period, log.today), like)


@router.get("/records")
async def records(db: DbDep, at: NowDep) -> RecordsView:
    """Every personal best, newest first, the highlights of the whole history, and a line for
    each past month with a workout."""
    return recap.records_view(await load_log(db, at))


@router.get("/months/{month}")
async def month_recap(
    month: Annotated[str, Path(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")], db: DbDep, at: NowDep
) -> MonthPage:
    """One past month, as "2026-11". 404 `month_not_found` for a month that is not over in the
    user's time zone or had no workout."""
    page = recap.month_page(await load_log(db, at), month)
    if page is None:
        raise ApiError("month_not_found", 404)
    return page


@router.get("/exercises/{slug}")
async def exercise_progress(
    slug: str,
    db: DbDep,
    at: NowDep,
    first: Annotated[date | None, Query(alias="from")] = None,
    last: Annotated[date | None, Query(alias="to")] = None,
    period: PeriodKey | None = None,
) -> ExerciseProgress:
    """Every finished session of one exercise, working sets only, with personal records.

    `period`, or `from` and `to` (calendar days in the user's time zone, both inclusive), cut
    the points, sessions, rep bests, results and records counted; giving both ways is 422
    `invalid_input`. An exercise in the library the user never trained is 200 with no points. A
    slug with no library row (or someone else's custom exercise) is 404 `exercise_not_found`,
    unless the user has logged sets for it (a deleted custom exercise): then the history is
    served. `records`, the per-point `records` flags, a session's `record`, `goal` and
    `pace_weeks` are all-time; a one-sided exercise is flagged per side. `held` is about today:
    a held lift has no `goal` and no `pace_weeks`.
    """
    if period is not None and (first is not None or last is not None):
        raise ApiError("invalid_input", 422, {"fields": ["query.period"]})
    exercise = await _known_exercise(db, slug)
    log = await load_log(db, at)
    if period is not None:
        span = period_of(period, log.today)
        if span.first is not None:  # "all" cuts nothing, as giving no days does
            first, last = span.first, span.last
    elif first is None and last is None:
        span = Period(None, log.today)
    else:  # a Period without a first day is "all", so give the open end a day of its own
        span = Period(first or date.min, last or date.max)
    sets = [x for session in log.sessions for x in session.sets]
    series = queries.exercise_series(
        logged_by_lift(sets).get(slug, []), exercise, log.records, first, last
    )
    return trend.exercise_page(log, slug, span, series)


@router.get("/board")
async def board(
    db: DbDep, at: NowDep, plan_id: UUID | None = None, workout_id: Id | None = None
) -> Board:
    """Today's figures: the plate, nearly yours, the last workouts and the plates won.

    `plan_id` and `workout_id` name the workout Today shows; give both, or neither when there is
    none. One alone is 422 `invalid_input`; a plan or workout that is not the caller's is 404
    `plan_not_found` or `workout_not_found`.
    """
    if (plan_id is None) != (workout_id is None):
        raise ApiError("invalid_input", 422, {"fields": ["query.plan_id", "query.workout_id"]})
    chosen = (plan_id, workout_id) if plan_id and workout_id else None
    return await today_board.board(db, at, chosen)
