"""Seeding the shared library: the dataset mapping, idempotency and our own YAML."""

from pathlib import Path
from typing import Any

import pytest
import yaml
from sqlalchemy import func, select, text
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from conftest import SAMPLE_DATASET, TEST_OWNER_URL
from gymtracker.db.engine import system_db, user_db
from gymtracker.exercises import seed
from gymtracker.exercises.models import Exercise, ExerciseSubstitution, ExerciseText
from gymtracker.exercises.seed import (
    ExerciseRecord,
    NameOverride,
    _check_image_path,
    load_custom_exercises,
    load_library,
    load_name_overrides,
    load_substitutions,
    map_dataset_record,
    run,
    with_common_name,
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


async def test_seed_from_a_file_loads_offline_without_images(
    owner_engine: AsyncEngine, sample_dataset: list[dict[str, Any]], tmp_path: Path
) -> None:
    # The end-to-end tests seed this way: no network, so CI and a laptop get the same library.
    await run(tmp_path, dataset_file=SAMPLE_DATASET, owner_url=TEST_OWNER_URL)

    exercises, _ = await table_counts(owner_engine)
    assert exercises == len(sample_dataset) + len(load_custom_exercises())
    assert list(tmp_path.iterdir()) == []  # nothing downloaded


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


# Taking over every shared row of a library table: what a routing slip could do for a user.
TAKE_OVER_SHARED = {
    "exercises": "UPDATE exercises SET user_id = :me, source = 'user' WHERE user_id IS NULL",
    "exercise_texts": "UPDATE exercise_texts SET user_id = :me WHERE user_id IS NULL",
    "exercise_substitutions": (
        "UPDATE exercise_substitutions SET user_id = :me WHERE user_id IS NULL"
    ),
}
ADD_SHARED = {
    "exercise_texts": (
        "INSERT INTO exercise_texts (exercise_id, lang, user_id, name) "
        "SELECT id, 'xx', NULL, 'Sneaky' FROM exercises WHERE user_id IS NULL LIMIT 1"
    ),
    "exercise_substitutions": (
        "INSERT INTO exercise_substitutions (from_id, to_id, user_id, reason) "
        "SELECT a.id, b.id, NULL, '{}' FROM exercises a, exercises b "
        "WHERE a.id <> b.id AND NOT EXISTS (SELECT 1 FROM exercise_substitutions s "
        "WHERE s.from_id = a.id AND s.to_id = b.id) LIMIT 1"
    ),
}


async def shared_count(owner_engine: AsyncEngine, table: str) -> int:
    async with owner_engine.begin() as conn:
        query = f"SELECT count(*) FROM {table} WHERE user_id IS NULL"
        return int((await conn.execute(text(query))).scalar_one())


@pytest.mark.usefixtures("seeded_library")
@pytest.mark.parametrize("table", TAKE_OVER_SHARED)
async def test_users_cannot_change_or_remove_shared_rows(
    table: str, two_users: tuple[User, User], owner_engine: AsyncEngine
) -> None:
    """Shared rows are read-only for every user: the second barrier behind the routes."""
    a, _ = two_users
    before = await shared_count(owner_engine, table)
    assert before > 0
    async with user_db(a.id) as db:
        updated = await db.execute(text(TAKE_OVER_SHARED[table]), {"me": a.id})
        deleted = await db.execute(text(f"DELETE FROM {table} WHERE user_id IS NULL"))
    assert (updated.rowcount, deleted.rowcount) == (0, 0)  # type: ignore[attr-defined]
    assert await shared_count(owner_engine, table) == before


@pytest.mark.usefixtures("seeded_library")
@pytest.mark.parametrize("table", ADD_SHARED)
async def test_users_cannot_add_shared_texts_or_swaps(
    table: str, two_users: tuple[User, User]
) -> None:
    a, _ = two_users
    with pytest.raises(ProgrammingError, match="row-level security"):
        async with user_db(a.id) as db:
            await db.execute(text(ADD_SHARED[table]))


@pytest.mark.usefixtures("seeded_library")
async def test_users_can_still_change_and_remove_their_own_library_rows(
    two_users: tuple[User, User],
) -> None:
    a, _ = two_users
    async with user_db(a.id) as db:
        own = Exercise(
            slug="own-exercise",
            user_id=a.id,
            category="strength",
            equipment="dumbbell",
            pattern="push",
            body_region="upper",
            measure="weight_reps",
            primary_muscles=["chest"],
            source="user",
        )
        db.add(own)
        await db.flush()
        db.add(ExerciseText(exercise_id=own.id, lang="en", user_id=a.id, name="Own exercise"))
        shared_id = await db.scalar(select(Exercise.id).where(Exercise.user_id.is_(None)).limit(1))
        db.add(
            ExerciseSubstitution(
                from_id=own.id, to_id=shared_id, user_id=a.id, reason={"en": "Invented"}
            )
        )
        await db.flush()
        changes = [
            "UPDATE exercises SET equipment = 'cable' WHERE user_id = :me",
            "UPDATE exercise_texts SET name = 'Renamed' WHERE user_id = :me",
            "UPDATE exercise_substitutions SET reason = '{}' WHERE user_id = :me",
            "DELETE FROM exercise_substitutions WHERE user_id = :me",
            "DELETE FROM exercise_texts WHERE user_id = :me",
            "DELETE FROM exercises WHERE user_id = :me",
        ]
        counts = [(await db.execute(text(sql), {"me": a.id})).rowcount for sql in changes]  # type: ignore[attr-defined]
    assert counts == [1, 1, 1, 1, 1, 1]


def test_unsafe_image_paths_are_rejected() -> None:
    for bad in ("../outside.jpg", "/etc/passwd", "a/../../b.jpg"):
        with pytest.raises(ValueError, match="unsafe"):
            _check_image_path(bad)
    _check_image_path("Barbell_Squat/0.jpg")


# Every imported slug and name at the pinned commit, so offline tests can check our overrides.
DATASET_NAMES = SAMPLE_DATASET.parent / "dataset-names.txt"


def imported_names() -> dict[str, str]:
    lines = DATASET_NAMES.read_text("utf-8").splitlines()
    return dict(line.split("\t") for line in lines)


def imported_record(slug: str, name: str) -> ExerciseRecord:
    """A mapped dataset record with only the slug and name of interest."""
    return map_dataset_record(
        {
            "id": slug,
            "name": name,
            "category": "strength",
            "equipment": "machine",
            "force": "pull",
            "mechanic": "compound",
            "primaryMuscles": ["chest"],
            "secondaryMuscles": [],
            "images": [],
            "instructions": [],
        }
    )


def test_dataset_name_list_matches_the_pinned_dataset(
    sample_dataset: list[dict[str, Any]],
) -> None:
    names = imported_names()
    assert len(names) == 880
    for raw in sample_dataset:
        assert names[raw["id"].lower()] == raw["name"]


def test_a_rename_keeps_the_slug_and_the_old_name_as_an_alias() -> None:
    record = imported_record("butterfly", "Butterfly")
    renamed = with_common_name(
        record, NameOverride("butterfly", "Machine Chest Fly", ("Pec deck",))
    )
    assert (renamed.slug, renamed.name) == ("butterfly", "Machine Chest Fly")
    assert renamed.aliases == ["Butterfly", "Pec deck"]


def test_the_old_name_is_not_listed_twice() -> None:
    override = NameOverride("butterfly", "Machine Chest Fly", ("Pec deck", "Butterfly"))
    renamed = with_common_name(imported_record("butterfly", "Butterfly"), override)
    assert renamed.aliases == ["Butterfly", "Pec deck"]


def test_aliases_only_keep_the_imported_name() -> None:
    record = imported_record("fan_bike", "Fan Bike")
    changed = with_common_name(record, NameOverride("fan_bike", None, ("Assault bike",)))
    assert (changed.name, changed.aliases) == ("Fan Bike", ["Assault bike"])


def test_no_override_leaves_the_record_alone() -> None:
    record = imported_record("plank", "Plank")
    assert with_common_name(record, None) == imported_record("plank", "Plank")


def test_every_override_names_an_imported_slug() -> None:
    overrides = load_name_overrides()
    assert overrides
    assert sorted(set(overrides) - set(imported_names())) == []


def test_no_slug_is_overridden_twice() -> None:
    entries = yaml.safe_load(seed._data_text("dataset-names.yaml"))
    assert len(entries) == len(load_name_overrides())


def test_a_rename_never_changes_slug_or_one_sidedness() -> None:
    names = imported_names()
    for slug, override in load_name_overrides().items():
        record = imported_record(slug, names[slug])
        changed = with_common_name(record, override)
        assert (changed.slug, changed.is_unilateral) == (slug, record.is_unilateral), slug


def test_no_new_name_is_already_taken() -> None:
    def key(name: str) -> str:
        return name.casefold().replace(" ", "").replace("-", "")

    overrides = load_name_overrides()
    taken = imported_names() | {record.slug: record.name for record in load_custom_exercises()}
    final = {
        slug: (overrides[slug].name or name) if slug in overrides else name
        for slug, name in taken.items()
    }
    for slug, override in overrides.items():
        if override.name is None:
            continue
        others = [key(name) for other, name in final.items() if other != slug]
        others += [key(name) for other, name in taken.items() if other != slug]
        assert key(override.name) not in others, override.name


async def test_a_downloaded_dataset_without_an_overridden_slug_is_refused(
    owner_engine: AsyncEngine,
    sample_dataset: list[dict[str, Any]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def download(media_dir: Path, http: object) -> list[dict[str, Any]]:
        return sample_dataset

    monkeypatch.setattr(seed, "download_dataset", download)
    typo = {"buterfly": NameOverride("buterfly", "Machine Chest Fly", ())}
    monkeypatch.setattr(seed, "load_name_overrides", lambda: typo)

    with pytest.raises(ValueError, match="buterfly"):
        await run(tmp_path, owner_url=TEST_OWNER_URL)
    assert await table_counts(owner_engine) == (0, 0)


async def test_a_downloaded_dataset_with_every_overridden_slug_loads(
    owner_engine: AsyncEngine,
    sample_dataset: list[dict[str, Any]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def download(media_dir: Path, http: object) -> list[dict[str, Any]]:
        return sample_dataset

    monkeypatch.setattr(seed, "download_dataset", download)
    known = {"plank": NameOverride("plank", None, ("Front plank",))}
    monkeypatch.setattr(seed, "load_name_overrides", lambda: known)

    await run(tmp_path, owner_url=TEST_OWNER_URL)
    exercises, _ = await table_counts(owner_engine)
    assert exercises == len(sample_dataset) + len(load_custom_exercises())
