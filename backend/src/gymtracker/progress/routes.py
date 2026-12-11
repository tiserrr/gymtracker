"""Progress routes. Read-only, in the caller's row-level-security transaction."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query

from gymtracker.auth.deps import DbDep, NowDep
from gymtracker.errors import ApiError
from gymtracker.progress import queries
from gymtracker.progress.queries import ExerciseProgress, Overview

router = APIRouter(prefix="/progress", tags=["progress"])


@router.get("/exercises/{slug}")
async def exercise_progress(
    slug: str,
    db: DbDep,
    first: Annotated[date | None, Query(alias="from")] = None,
    last: Annotated[date | None, Query(alias="to")] = None,
) -> ExerciseProgress:
    """Every finished session of one exercise, working sets only, with personal records.

    `from` and `to` are calendar days in the user's time zone, both inclusive. An exercise in
    the library the user never trained is 200 with no points; a slug that is not in the library
    (or is someone else's custom exercise) is 404 `exercise_not_found`.
    """
    exercise = await queries.find_exercise(db, slug)
    if exercise is None:
        raise ApiError("exercise_not_found", 404)
    return await queries.exercise_progress(db, exercise, first, last)


@router.get("/overview")
async def overview(
    db: DbDep, at: NowDep, weeks: Annotated[int, Query(ge=1, le=52)] = 8
) -> Overview:
    """Workouts done against planned per week (Monday to Sunday, user's zone), oldest first."""
    return await queries.overview(db, at, weeks)
