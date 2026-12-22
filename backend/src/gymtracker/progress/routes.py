"""Progress routes. Read-only, in the caller's row-level-security transaction."""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from gymtracker.auth.deps import DbDep, NowDep
from gymtracker.errors import ApiError
from gymtracker.plans.document import Id
from gymtracker.progress import queries, today_board
from gymtracker.progress.queries import ExerciseProgress, Overview, TrainedExercise
from gymtracker.progress.today_board import Board

router = APIRouter(prefix="/progress", tags=["progress"])


@router.get("/exercises")
async def trained_exercises(db: DbDep) -> list[TrainedExercise]:
    """Every exercise the user has done (working sets, finished sessions), most recent first,
    each with its newest point. A deleted custom exercise stays, with `name` None."""
    return await queries.trained_exercises(db)


@router.get("/exercises/{slug}")
async def exercise_progress(
    slug: str,
    db: DbDep,
    first: Annotated[date | None, Query(alias="from")] = None,
    last: Annotated[date | None, Query(alias="to")] = None,
) -> ExerciseProgress:
    """Every finished session of one exercise, working sets only, with personal records.

    `from` and `to` are calendar days in the user's time zone, both inclusive. An exercise in
    the library the user never trained is 200 with no points. A slug with no library row (or
    someone else's custom exercise) is 404 `exercise_not_found`, unless the user has logged sets
    for it (a deleted custom exercise): then the history is served. `records` and the per-point
    `records` flags are all-time and ignore `from`/`to`; a one-sided exercise is flagged per side.
    """
    exercise = await queries.find_exercise(db, slug)
    # A deleted custom exercise has no library row but its history stays visible.
    if exercise is None and not await queries.has_own_sets(db, slug):
        raise ApiError("exercise_not_found", 404)
    return await queries.exercise_progress(db, slug, exercise, first, last)


@router.get("/overview")
async def overview(
    db: DbDep, at: NowDep, weeks: Annotated[int, Query(ge=1, le=52)] = 8
) -> Overview:
    """Workouts done against planned per week (Monday to Sunday, user's zone), oldest first."""
    return await queries.overview(db, at, weeks)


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
