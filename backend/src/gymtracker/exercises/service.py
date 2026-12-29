"""Creating a private exercise: for its owner in the app, and for their agent."""

import secrets
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise, ExerciseText

FALLBACK_LANG = "en"
SLUG_ATTEMPTS = 5
# A short list per field keeps custom exercises tidy.
ShortText = Annotated[str, Field(min_length=1, max_length=200)]
TextList = Annotated[list[ShortText], Field(max_length=30)]
MuscleList = Annotated[list[ShortText], Field(max_length=10)]
BodyRegion = Literal["upper", "lower", "core", "full"]
Measure = Literal["weight_reps", "reps", "time", "distance", "intervals"]


class ExerciseIn(BaseModel):
    """What a user sends to create or replace a custom exercise."""

    model_config = ConfigDict(extra="forbid")

    name: ShortText
    equipment: ShortText
    pattern: ShortText = "other"
    body_region: BodyRegion
    measure: Measure
    is_unilateral: bool = False
    primary_muscles: Annotated[list[ShortText], Field(min_length=1, max_length=10)]
    secondary_muscles: MuscleList = []
    aliases: TextList = []
    instructions: TextList = []
    cues: TextList = []


async def create_exercise(db: AsyncSession, user_id: UUID, body: ExerciseIn) -> Exercise:
    """A private exercise of this person, under a slug nobody has."""
    for _ in range(SLUG_ATTEMPTS):
        exercise = Exercise(
            slug=f"custom-{secrets.token_hex(4)}",  # 8 hex characters
            user_id=user_id,
            category="custom",
            source="user",
            **body.model_dump(
                include={"equipment", "pattern", "body_region", "measure", "is_unilateral"}
            ),
            primary_muscles=body.primary_muscles,
            secondary_muscles=body.secondary_muscles,
            body_areas=[],
            images=[],
        )
        try:
            # A savepoint, so a slug that is already taken does not abort the transaction.
            async with db.begin_nested():
                db.add(exercise)
                await db.flush()
            break
        except IntegrityError:
            continue
    else:
        raise ApiError("slug_unavailable", 503)
    db.add(
        ExerciseText(
            exercise_id=exercise.id,
            lang=FALLBACK_LANG,  # custom text is stored in English, the fallback for any locale
            user_id=user_id,
            name=body.name,
            aliases=body.aliases,
            instructions=body.instructions,
            cues=body.cues,
        )
    )
    await db.flush()
    return exercise
