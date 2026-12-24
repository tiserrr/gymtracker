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
    UNILATERAL_NAME,
    ExerciseRecord,
    NameOverride,
    _check_image_path,
    body_region_for,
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
    rehab = own_file("custom-exercises.yaml")
    assert len(rehab) >= 24
    for record in rehab:
        assert record.cues, record.slug
        assert record.body_areas, record.slug
        assert record.instructions, record.slug
        assert record.source == "gymtracker"


def own_file(name: str) -> list[ExerciseRecord]:
    """The exercises `load_custom_exercises` returns that come from one of its files."""
    slugs = {entry["slug"] for entry in yaml.safe_load(seed._data_text(name))}
    return [record for record in load_custom_exercises() if record.slug in slugs]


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


# The new names the exercise library design (§6) gives, by slug.
COMMON_NAMES = {
    "split_squat_with_dumbbells": "Bulgarian Split Squat",
    "bent_over_two-arm_long_bar_row": "Landmine Row",
    "bent_over_one-arm_long_bar_row": "Single-Arm Landmine Row",
    "landmine_180s": "Landmine Rotation",
    "single-arm_linear_jammer": "Landmine Push Press",
    "dumbbell_incline_row": "Chest-Supported Dumbbell Row",
    "lying_t-bar_row": "Chest-Supported T-Bar Row",
    "lying_cambered_barbell_row": "Seal Row",
    "leverage_iso_row": "Machine Row",
    "leverage_chest_press": "Machine Chest Press",
    "butterfly": "Machine Chest Fly",
    "reverse_machine_flyes": "Machine Reverse Fly",
    "standing_low-pulley_deltoid_raise": "Cable Lateral Raise",
    "thigh_abductor": "Hip Abduction Machine",
    "thigh_adductor": "Hip Adduction Machine",
    "floor_glute-ham_raise": "Nordic Hamstring Curl",
    "dumbbell_rear_lunge": "Dumbbell Reverse Lunge",
    "air_bike": "Bicycle Crunch",
}


def test_every_agreed_rename_is_there() -> None:
    overrides = load_name_overrides()
    assert {slug: o.name for slug, o in overrides.items() if o.name} == COMMON_NAMES


def test_no_slug_is_overridden_twice() -> None:
    entries = yaml.safe_load(seed._data_text("dataset-names.yaml"))
    assert len(entries) == len(load_name_overrides())


def test_a_rename_never_changes_slug_or_one_sidedness() -> None:
    names = imported_names()
    for slug, override in load_name_overrides().items():
        record = imported_record(slug, names[slug])
        changed = with_common_name(record, override)
        assert (changed.slug, changed.is_unilateral) == (slug, record.is_unilateral), slug


def key(name: str) -> str:
    """Names that differ only in case, spaces or hyphens are the same name."""
    return name.casefold().replace(" ", "").replace("-", "")


def test_no_new_name_is_already_taken() -> None:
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


# The lifts the exercise library design (§5) adds.
NEW_LIFTS = {
    # landmine
    "Landmine Press",
    "Half-Kneeling Landmine Press",
    "Landmine Squat",
    "Landmine Romanian Deadlift",
    "Landmine Reverse Lunge",
    # press and shoulders
    "Half-Kneeling Dumbbell Press",
    "Z Press",
    "Deficit Push-Up",
    "Weighted Push-Up",
    "Paused Bench Press",
    "Machine Lateral Raise",
    "Cable Y-Raise",
    # pull
    "Meadows Row",
    "Pendlay Row",
    "Neutral-Grip Lat Pulldown",
    "Machine-Assisted Pull-Up",
    "Half-Kneeling Single-Arm Lat Pulldown",
    # squat and knee
    "Belt Squat",
    "Pendulum Squat",
    "Safety Bar Squat",
    "Paused Squat",
    "Heel-Elevated Goblet Squat",
    "Front-Foot-Elevated Split Squat",
    "Dumbbell Walking Lunge",
    "Lateral Lunge",
    "Step-Down",
    "Single-Leg Leg Press",
    "Reverse Nordic Curl",
    # hinge and hip
    "Dumbbell Romanian Deadlift",
    "Dumbbell Single-Leg Romanian Deadlift",
    "B-Stance Romanian Deadlift",
    "Dumbbell Hip Thrust",
    "Machine Hip Thrust",
    "Single-Leg Hip Thrust",
    "Two-Hand Kettlebell Swing",
    "Cable Hip Abduction",
    # arms and lower leg
    "Bayesian Cable Curl",
    "Cross-Body Cable Triceps Extension",
    "Tibialis Raise",
    # core and carries
    "Suitcase Carry",
    "Front Rack Carry",
    "Overhead Carry",
    "Hollow Hold",
    "Hanging Knee Raise",
    "Bear Crawl",
    # cardio
    "Ski Erg",
    "Incline Treadmill Walk",
}
TIMED_LIFTS = {
    "Suitcase Carry",
    "Front Rack Carry",
    "Overhead Carry",
    "Hollow Hold",
    "Bear Crawl",
    "Ski Erg",
    "Incline Treadmill Walk",
}
# Every value `pattern_for` gives the imported exercises.
PATTERNS = {"push", "pull", "static", "compound", "isolation", "mobility", "other"}


def strength_lifts() -> list[ExerciseRecord]:
    return own_file("strength-exercises.yaml")


def test_every_new_lift_is_there_with_its_name_as_slug() -> None:
    assert len(NEW_LIFTS) == 47
    lifts = strength_lifts()
    assert sorted(lift.name for lift in lifts) == sorted(NEW_LIFTS)
    for lift in lifts:
        assert lift.slug == lift.name.lower().replace(" ", "-")


def test_our_slugs_are_unique_and_not_imported_ones() -> None:
    slugs = [record.slug for record in load_custom_exercises()]
    assert len(slugs) == len(set(slugs))
    assert set(slugs).isdisjoint(imported_names())


def test_no_new_lift_is_already_there_under_any_name() -> None:
    lifts = strength_lifts()
    assert lifts
    taken = {key(name): slug for slug, name in imported_names().items()}
    for slug, override in load_name_overrides().items():
        taken |= {key(name): slug for name in (override.name, *override.aliases) if name}
    for record in own_file("custom-exercises.yaml"):
        taken |= {key(name): record.slug for name in (record.name, *record.aliases)}
    for lift in lifts:
        for name in (lift.name, *lift.aliases):
            assert key(name) not in taken, f"{lift.slug}: {name!r} is {taken[key(name)]}"
            taken[key(name)] = lift.slug  # so two new lifts cannot share a name either


def test_new_lifts_say_how_to_do_them() -> None:
    lifts = strength_lifts()
    assert lifts
    for lift in lifts:
        assert lift.instructions, lift.slug
        assert all(step.strip() for step in lift.instructions), lift.slug
        assert len(lift.cues) in (2, 3), lift.slug
        assert lift.primary_muscles, lift.slug


def test_new_lifts_use_only_values_the_library_has(sample_dataset: list[dict[str, Any]]) -> None:
    lifts = strength_lifts()
    assert lifts
    known = [map_dataset_record(raw) for raw in sample_dataset] + own_file("custom-exercises.yaml")
    equipment = {record.equipment for record in known}
    muscles = {m for record in known for m in record.primary_muscles + record.secondary_muscles}
    for lift in lifts:
        assert lift.equipment in equipment, lift.slug
        assert set(lift.primary_muscles + lift.secondary_muscles) <= muscles, lift.slug
        assert lift.pattern in PATTERNS, lift.slug
        assert lift.category in {"strength", "cardio"}, lift.slug
        # the same rule as for imported exercises, so both kinds sort alike
        assert lift.body_region == body_region_for(lift.primary_muscles), lift.slug


def test_new_carries_holds_and_cardio_are_timed() -> None:
    timed = {lift.name for lift in strength_lifts() if lift.measure == "time"}
    assert timed == TIMED_LIFTS


def test_assistance_is_not_logged_as_a_lifted_weight() -> None:
    # On this machine more kilos make it easier, so they must never count as a personal best.
    lifts = {lift.slug: lift for lift in strength_lifts()}
    assert lifts["machine-assisted-pull-up"].measure == "reps"


def test_new_lifts_named_one_sided_are_one_sided() -> None:
    one_sided = {lift.name for lift in strength_lifts() if lift.is_unilateral}
    by_name = {name for name in NEW_LIFTS if UNILATERAL_NAME.search(name)}
    assert by_name <= one_sided
    # and some whose name does not say so
    assert {"Landmine Press", "Meadows Row", "Step-Down", "Suitcase Carry"} <= one_sided
    assert one_sided.isdisjoint({"Landmine Squat", "Belt Squat", "Two-Hand Kettlebell Swing"})


def test_new_lifts_have_swaps_that_the_sample_can_resolve(
    sample_dataset: list[dict[str, Any]],
) -> None:
    # Tests and e2e seed from the sample, so a swap to any other imported exercise would break them.
    known = {raw["id"].lower() for raw in sample_dataset}
    known |= {record.slug for record in load_custom_exercises()}
    swaps = load_substitutions()
    assert {slug for swap in swaps for slug in (swap.from_slug, swap.to_slug)} <= known
    new = {lift.slug for lift in strength_lifts()}
    assert len([swap for swap in swaps if {swap.from_slug, swap.to_slug} & new]) >= 15
