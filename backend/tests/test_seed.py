"""Seeding the shared library: the dataset mapping, idempotency and our own YAML."""

from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from gymtracker.db.engine import system_db, user_db
from gymtracker.exercises.models import Exercise, ExerciseSubstitution
from gymtracker.exercises.seed import (
    _check_image_path,
    load_custom_exercises,
    load_library,
    load_substitutions,
    map_dataset_record,
)
from gymtracker.users.models import User


def record_named(dataset: list[dict[str, Any]], name: str) -> dict[str, Any]:
    return next(raw for raw in dataset if raw["name"] == name)


def test_mapping_rules(sample_dataset: list[dict[str, Any]]) -> None:
    squat = map_dataset_record(record_named(sample_dataset, "Barbell Squat"))
    assert squat.slug == "barbell_squat"
    assert (squat.body_region, squat.measure, squat.is_unilateral) == (
        "lower",
        "weight_reps",
        False,
    )

    row = map_dataset_record(record_named(sample_dataset, "One-Arm Dumbbell Row"))
    assert row.is_unilateral is True
    assert (row.body_region, row.equipment) == ("upper", "dumbbell")

    stretch = map_dataset_record(record_named(sample_dataset, "Hamstring Stretch"))
    assert stretch.measure == "time"
    assert stretch.equipment == "none"  # the dataset has null here

    assert map_dataset_record(record_named(sample_dataset, "Bicycling")).measure == "time"
    assert map_dataset_record(record_named(sample_dataset, "Pushups")).measure == "reps"
    assert map_dataset_record(record_named(sample_dataset, "Plank")).body_region == "core"
    goblet = map_dataset_record(record_named(sample_dataset, "Goblet Squat"))
    assert goblet.equipment == "kettlebell"
    assert goblet.images == [
        "free-exercise-db/Goblet_Squat/0.jpg",
        "free-exercise-db/Goblet_Squat/1.jpg",
    ]


async def table_counts(owner_engine: AsyncEngine) -> tuple[int, int]:
    async with async_sessionmaker(owner_engine)() as session, session.begin():
        exercises = await session.scalar(select(func.count()).select_from(Exercise))
        swaps = await session.scalar(select(func.count()).select_from(ExerciseSubstitution))
    assert exercises is not None
    assert swaps is not None
    return exercises, swaps


async def test_seed_is_idempotent(
    owner_engine: AsyncEngine, sample_dataset: list[dict[str, Any]], seeded_library: None
) -> None:
    first = await table_counts(owner_engine)
    assert first[0] == len(sample_dataset) + len(load_custom_exercises())
    async with async_sessionmaker(owner_engine)() as session, session.begin():
        await load_library(session, sample_dataset, load_custom_exercises(), load_substitutions())
    assert await table_counts(owner_engine) == first


def test_custom_yaml_has_cues_and_body_areas() -> None:
    custom = load_custom_exercises()
    assert len(custom) >= 24
    assert len({record.slug for record in custom}) == len(custom)
    for record in custom:
        assert record.cues, record.slug
        assert record.body_areas, record.slug
        assert record.instructions, record.slug
        assert record.source == "gymtracker"


async def test_substitutions_have_reasons(owner_engine: AsyncEngine, seeded_library: None) -> None:
    pairs = load_substitutions()
    assert len(pairs) >= 30
    assert len({(pair.from_slug, pair.to_slug) for pair in pairs}) == len(pairs)
    for pair in pairs:
        assert pair.reason["en"].strip(), (pair.from_slug, pair.to_slug)
    # seeding resolved every slug, and every pair is stored
    assert (await table_counts(owner_engine))[1] == len(pairs)


@pytest.mark.usefixtures("seeded_library")
async def test_shared_rows_visible_to_all_and_not_writable_by_users(
    two_users: tuple[User, User],
) -> None:
    """Shared rows are visible to everybody (allow_global_rows) and the app role cannot add any."""
    a, b = two_users
    async with user_db(a.id) as db:
        seen_by_a = await db.scalar(select(func.count()).select_from(Exercise))
    async with user_db(b.id) as db:
        seen_by_b = await db.scalar(select(func.count()).select_from(Exercise))
    assert seen_by_a == seen_by_b
    assert seen_by_a is not None
    assert seen_by_a > 60
    async with system_db() as db:  # even with no user, rows without an owner are visible
        assert await db.scalar(select(func.count()).select_from(Exercise)) == seen_by_a

    with pytest.raises(ProgrammingError, match="row-level security"):
        async with user_db(a.id) as db:
            db.add(
                Exercise(
                    slug="sneaky-global",
                    user_id=None,
                    category="x",
                    equipment="x",
                    pattern="x",
                    body_region="upper",
                    measure="reps",
                    primary_muscles=["chest"],
                    source="gymtracker",
                )
            )
            await db.flush()


def test_unsafe_image_paths_are_rejected() -> None:
    for bad in ("../outside.jpg", "/etc/passwd", "a/../../b.jpg"):
        with pytest.raises(ValueError, match="unsafe"):
            _check_image_path(bad)
    _check_image_path("Barbell_Squat/0.jpg")
