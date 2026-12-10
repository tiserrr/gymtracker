"""A plan's predicted time per workout and its weekly sets per muscle (spec §9.6, §9.7).

Reads the user's settings, their learned pace and the exercise library, then hands the
arithmetic to `training/`. Used by the plan routes and by Today.
"""

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise
from gymtracker.plans.document import ExerciseItem, PlanDocument
from gymtracker.training.prediction import WorkoutPrediction, predict_workout
from gymtracker.training.volume import ExerciseInfo, weekly_sets_by_muscle
from gymtracker.users.models import UserSettings
from gymtracker.workouts.finish import load_corrections, prediction_settings


class PlanPrediction(BaseModel):
    workouts: dict[str, WorkoutPrediction]  # workout id -> predicted time
    week_total_s: int  # every workout of the plan added up
    sets_by_muscle: dict[str, float]


def _slugs_in(doc: PlanDocument) -> set[str]:
    slugs: set[str] = set()
    for workout in doc.workouts:
        for section in workout.sections:
            for item in section.items:
                if isinstance(item, ExerciseItem):
                    slugs.add(item.exercise)
                else:
                    slugs.update(member.exercise for member in item.members)
    return slugs


async def predict_plan(db: AsyncSession, doc: PlanDocument) -> PlanPrediction:
    """Time and weekly volume for a plan, from the user's settings, their learned pace and the
    exercise library.

    Plan-level warm-up counts are the configured steps (preparing a workout knows the real
    ones). Learned corrections apply per exercise once it has 3 sessions (spec §9.6).
    """
    settings = prediction_settings(await db.scalar(select(UserSettings)))
    corrections = await load_corrections(db)
    # One query for every exercise in the plan (row-level security hides other users' custom ones).
    rows = await db.execute(
        select(Exercise.slug, Exercise.primary_muscles, Exercise.secondary_muscles).where(
            Exercise.slug.in_(_slugs_in(doc))
        )
    )
    exercises = {slug: ExerciseInfo(primary, secondary) for slug, primary, secondary in rows}

    workouts = {}
    for workout in doc.workouts:
        warmup_counts = {
            item.id: len(item.warmup.sets) if item.warmup.enabled else 0
            for section in workout.sections
            for item in section.items
            if isinstance(item, ExerciseItem)
        }
        workouts[workout.id] = predict_workout(
            workout, settings=settings, warmup_counts=warmup_counts, corrections=corrections
        )
    return PlanPrediction(
        workouts=workouts,
        week_total_s=sum(p.total_s for p in workouts.values()),
        sets_by_muscle=weekly_sets_by_muscle(doc, exercises),
    )
