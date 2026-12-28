"""Exercise library routes: search, detail, and a user's private custom exercises."""

import secrets
from collections.abc import Sequence
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.deps import CurrentUserDep, DbDep
from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise, ExerciseSubstitution, ExerciseText
from gymtracker.exercises.search import ExerciseSummary, search_exercises
from gymtracker.users.export import register_exporter
from gymtracker.users.models import UserSettings

router = APIRouter(tags=["exercises"])

FALLBACK_LANG = "en"
SLUG_ATTEMPTS = 5
# A short list per field keeps custom exercises tidy.
ShortText = Annotated[str, Field(min_length=1, max_length=200)]
TextList = Annotated[list[ShortText], Field(max_length=30)]
MuscleList = Annotated[list[ShortText], Field(max_length=10)]


class ExerciseIn(BaseModel):
    """What a user sends to create or replace a custom exercise."""

    model_config = ConfigDict(extra="forbid")

    name: ShortText
    equipment: ShortText
    pattern: ShortText = "other"
    body_region: Literal["upper", "lower", "core", "full"]
    measure: Literal["weight_reps", "reps", "time", "distance", "intervals"]
    is_unilateral: bool = False
    primary_muscles: Annotated[list[ShortText], Field(min_length=1, max_length=10)]
    secondary_muscles: MuscleList = []
    aliases: TextList = []
    instructions: TextList = []
    cues: TextList = []


class SubstitutionOut(BaseModel):
    slug: str
    name: str
    reason: str | None


class ExerciseDetail(ExerciseSummary):
    aliases: list[str]
    instructions: list[str]
    cues: list[str]
    substitutions: list[SubstitutionOut]


async def locale_of(db: AsyncSession) -> str:
    """The signed-in user's language; row-level security leaves only their settings row."""
    return await db.scalar(select(UserSettings.locale)) or FALLBACK_LANG


async def find_exercise(db: AsyncSession, slug: str) -> Exercise:
    """A shared exercise or the caller's own. Someone else's custom exercise is simply absent."""
    exercise = await db.scalar(select(Exercise).where(Exercise.slug == slug))
    if exercise is None:
        raise ApiError("exercise_not_found", 404)
    return exercise


async def _find_own(db: AsyncSession, slug: str) -> Exercise:
    exercise = await find_exercise(db, slug)
    if exercise.user_id is None:
        raise ApiError("not_editable", 403)
    return exercise


def summary_fields(exercise: Exercise, text_row: ExerciseText) -> dict[str, Any]:
    return {
        "slug": exercise.slug,
        "name": text_row.name,
        "category": exercise.category,
        "equipment": exercise.equipment,
        "pattern": exercise.pattern,
        "body_region": exercise.body_region,
        "measure": exercise.measure,
        "is_unilateral": exercise.is_unilateral,
        "primary_muscles": exercise.primary_muscles,
        "secondary_muscles": exercise.secondary_muscles,
        "body_areas": exercise.body_areas,
        "images": exercise.images,
        "source": exercise.source,
        "is_custom": exercise.user_id is not None,
    }


async def _text_for(db: AsyncSession, exercise_id: Any, lang: str) -> ExerciseText:
    """The exercise's text in `lang`, or English when it has not been translated."""
    rows = (
        await db.scalars(select(ExerciseText).where(ExerciseText.exercise_id == exercise_id))
    ).all()
    by_lang = {row.lang: row for row in rows}
    found = by_lang.get(lang) or by_lang.get(FALLBACK_LANG)
    if found is None:
        raise RuntimeError("exercise has no English text")  # every writer stores one
    return found


async def exercise_detail(db: AsyncSession, exercise: Exercise, lang: str) -> ExerciseDetail:
    texts = await _text_for(db, exercise.id, lang)
    swaps = await db.execute(
        select(ExerciseSubstitution.reason, Exercise.slug, ExerciseText)
        .join(Exercise, Exercise.id == ExerciseSubstitution.to_id)
        .join(ExerciseText, ExerciseText.exercise_id == Exercise.id)
        .where(
            ExerciseSubstitution.from_id == exercise.id,
            ExerciseText.lang.in_([lang, FALLBACK_LANG]),
        )
    )
    # Each target has an English text and maybe one in `lang`; prefer `lang`.
    chosen: dict[str, tuple[dict[str, Any], ExerciseText]] = {}
    for reason, slug, target_text in swaps:
        if slug not in chosen or target_text.lang == lang:
            chosen[slug] = (reason, target_text)
    return ExerciseDetail(
        **summary_fields(exercise, texts),
        aliases=texts.aliases,
        instructions=texts.instructions,
        cues=texts.cues,
        substitutions=[
            SubstitutionOut(
                slug=slug,
                name=target_text.name,
                reason=reason.get(lang) or reason.get(FALLBACK_LANG),
            )
            for slug, (reason, target_text) in sorted(
                chosen.items(), key=lambda item: item[1][1].name
            )
        ],
    )


@router.get("/exercises")
async def list_exercises(
    db: DbDep,
    q: str | None = None,
    muscle: Annotated[list[str] | None, Query()] = None,
    equipment: Annotated[list[str] | None, Query()] = None,
    pattern: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> Sequence[ExerciseSummary]:
    return await search_exercises(
        db,
        q=q,
        muscles=muscle or [],
        equipment=equipment or [],
        pattern=pattern,
        lang=await locale_of(db),
        limit=limit,
        offset=offset,
    )


@router.get("/exercises/{slug}")
async def get_exercise(slug: str, db: DbDep) -> ExerciseDetail:
    return await exercise_detail(db, await find_exercise(db, slug), await locale_of(db))


@router.post("/exercises", status_code=201)
async def create_exercise(body: ExerciseIn, db: DbDep, current: CurrentUserDep) -> ExerciseDetail:
    lang = await locale_of(db)
    for _ in range(SLUG_ATTEMPTS):
        exercise = Exercise(
            slug=f"custom-{secrets.token_hex(4)}",  # 8 hex characters
            user_id=current.id,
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
            user_id=current.id,
            name=body.name,
            aliases=body.aliases,
            instructions=body.instructions,
            cues=body.cues,
        )
    )
    await db.flush()
    return await exercise_detail(db, exercise, lang)


@router.put("/exercises/{slug}")
async def update_exercise(slug: str, body: ExerciseIn, db: DbDep) -> ExerciseDetail:
    exercise = await _find_own(db, slug)
    lang = await locale_of(db)
    for field in ("equipment", "pattern", "body_region", "measure", "is_unilateral"):
        setattr(exercise, field, getattr(body, field))
    exercise.primary_muscles = body.primary_muscles
    exercise.secondary_muscles = body.secondary_muscles
    texts = await db.get_one(ExerciseText, (exercise.id, FALLBACK_LANG))
    texts.name = body.name
    texts.aliases = body.aliases
    texts.instructions = body.instructions
    texts.cues = body.cues
    await db.flush()
    return await exercise_detail(db, exercise, lang)


@router.delete("/exercises/{slug}", status_code=204, response_class=Response)
async def delete_exercise(slug: str, db: DbDep) -> Response:
    await db.delete(await _find_own(db, slug))
    return Response(status_code=204)


@router.get("/muscles")
async def list_muscles(db: DbDep) -> list[str]:
    """Every muscle used by a visible exercise, for the filter."""
    rows = await db.scalars(
        text(
            "SELECT DISTINCT unnest(primary_muscles || secondary_muscles) AS muscle "
            "FROM exercises ORDER BY muscle"
        )
    )
    return list(rows)


@router.get("/equipment")
async def list_equipment(db: DbDep) -> list[str]:
    rows = await db.scalars(select(Exercise.equipment).distinct().order_by(Exercise.equipment))
    return list(rows)


async def _export_custom_exercises(db: AsyncSession) -> list[dict[str, Any]]:
    """The user's own exercises for `GET /me/export` (row-level security shows only theirs)."""
    mine = (
        await db.scalars(
            select(Exercise).where(Exercise.user_id.is_not(None)).order_by(Exercise.slug)
        )
    ).all()
    return [(await exercise_detail(db, exercise, FALLBACK_LANG)).model_dump() for exercise in mine]


register_exporter("custom_exercises", _export_custom_exercises)
