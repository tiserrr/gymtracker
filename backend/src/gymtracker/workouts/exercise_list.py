"""All exercises in one short list, so that the phone can swap to any of them, or add one,
without signal (adjust-today design §7).

Each comes with what a set of it needs: the weight step, the learned pace and, if the user has
done it, last time's sets, the marks and whether it is held. These are the figures a prepared
workout gives its own exercises, from the same functions (`prepare.py`).

The number of queries is the same however long the library and the history are. Row-level
security keeps both to the shared exercises and the caller's own rows.
"""

from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.search import search_exercises
from gymtracker.plans import service as plans
from gymtracker.progress.facts import MarksOut, Stack, load_facts, logged_by_lift, recent_stacks
from gymtracker.progress.held import Held, held_lifts
from gymtracker.training.rounding import increment_for
from gymtracker.users.models import UserSettings
from gymtracker.users.settings_routes import Increments
from gymtracker.workouts.finish import load_corrections
from gymtracker.workouts.prepare import STACKS, LastSession, last_session, local_today, marks_of


class ExerciseDone(BaseModel):
    """What the user did of an exercise, in finished workouts."""

    last: LastSession | None  # None only on the phone: first done there, without signal
    marks: MarksOut
    held: Held | None  # by the plan they follow


class ListedExercise(BaseModel):
    slug: str
    name: str
    aliases: list[str]
    equipment: str
    measure: str
    is_unilateral: bool
    primary_muscles: list[str]
    secondary_muscles: list[str]
    images: list[str]
    is_custom: bool
    step_kg: Decimal  # the user's weight step for this equipment
    pace: float | None  # the learned pace factor; None: not learned yet
    done: ExerciseDone | None  # None: never done


class ExerciseList(BaseModel):
    exercises: list[ListedExercise]  # by name
    stacks: list[Stack]  # the last 5 workouts: which ones the figures count


async def exercise_list(db: AsyncSession, now: datetime) -> ExerciseList:
    settings = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    increments = Increments.model_validate(settings.increments)
    zone = ZoneInfo(settings.timezone)
    plan = await plans.active_plan(db)
    doc = plans.document_of(await plans.current_revision(db, plan)) if plan else None

    facts = await load_facts(db, zone)
    history = logged_by_lift(facts)
    held = held_lifts(doc, facts, local_today(now, settings.timezone))
    pace = await load_corrections(db)

    def done(slug: str) -> ExerciseDone | None:
        marks = marks_of(history, slug)
        if marks is None:
            return None
        return ExerciseDone(last=last_session(history[slug]), marks=marks, held=held.get(slug))

    found = await search_exercises(
        db, q=None, muscles=[], equipment=[], pattern=None, lang=settings.locale, limit=None
    )
    return ExerciseList(
        exercises=[
            ListedExercise(
                slug=hit.slug,
                name=hit.name,
                aliases=hit.aliases,
                equipment=hit.equipment,
                measure=hit.measure,
                is_unilateral=hit.is_unilateral,
                primary_muscles=hit.primary_muscles,
                secondary_muscles=hit.secondary_muscles,
                images=hit.images,
                is_custom=hit.is_custom,
                step_kg=increment_for(hit.equipment, increments),
                pace=pace.get(hit.slug),
                done=done(hit.slug),
            )
            for hit in found
        ],
        stacks=await recent_stacks(db, zone, STACKS, facts),
    )
