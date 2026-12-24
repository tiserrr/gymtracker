"""Fill the shared exercise library: free-exercise-db plus the exercises we wrote.

Some imported exercises get a common name or other names from `data/dataset-names.yaml`.

    uv run python -m gymtracker.exercises.seed [--media-dir PATH] [--dataset FILE]

The command downloads the dataset and its images from a pinned commit, then loads everything.
Fetching and loading are separate functions, so tests load a small sample file offline.
Re-running is safe: rows are upserted by slug, so nothing is duplicated.

Shared rows have no owner, which row-level security only lets the table owner write. So this
runs over `GT_DATABASE_OWNER_URL`, never the app role. (The owner must be allowed to bypass
row-level security; the Docker Postgres user is a superuser, which does.)
"""

import argparse
import asyncio
import json
import re
from dataclasses import dataclass, field, replace
from importlib import resources
from pathlib import Path
from typing import Any

import httpx2
import yaml
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from gymtracker.config import get_settings
from gymtracker.db.engine import async_url
from gymtracker.exercises.models import Exercise, ExerciseSubstitution, ExerciseText

# The exact commit of github.com/yuhonas/free-exercise-db we import. Licence checked for this
# commit on 2026-12-10 (Unlicense); see docs/licences.md. Re-check the licence before changing.
FREE_EXERCISE_DB_SHA = "1932bd844ae839ec2d9bcdc95be43f49636ee0d4"
_RAW_BASE = f"https://raw.githubusercontent.com/yuhonas/free-exercise-db/{FREE_EXERCISE_DB_SHA}"
DATASET_URL = f"{_RAW_BASE}/dist/exercises.json"
IMAGE_URL = f"{_RAW_BASE}/exercises/{{path}}"
# Images are copied here (below the media directory) and served by our own web container.
MEDIA_SUBDIR = "free-exercise-db"
LANG = "en"

LOWER_BODY = {"quadriceps", "hamstrings", "glutes", "calves", "adductors", "abductors"}
CORE = {"abdominals", "lower back"}
UNILATERAL_NAME = re.compile(
    r"(single|one)[- ](arm|leg)|alternat|unilateral|lunge|split squat|step-?up", re.IGNORECASE
)
# The dataset spells it "kettlebells"; our increments setting says "kettlebell".
EQUIPMENT_NAMES = {"kettlebells": "kettlebell", None: "none"}


@dataclass
class ExerciseRecord:
    """One exercise as we store it: a row of `exercises` plus its English text."""

    slug: str
    name: str
    category: str
    equipment: str
    pattern: str
    body_region: str
    measure: str
    is_unilateral: bool
    primary_muscles: list[str]
    source: str
    secondary_muscles: list[str] = field(default_factory=list)
    body_areas: list[str] = field(default_factory=list)
    images: list[str] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)
    instructions: list[str] = field(default_factory=list)
    cues: list[str] = field(default_factory=list)


@dataclass
class SubstitutionRecord:
    from_slug: str
    to_slug: str
    reason: dict[str, str]


@dataclass(frozen=True)
class NameOverride:
    """A better name, or more names, for one imported exercise."""

    slug: str
    name: str | None  # None: the imported name stays
    aliases: tuple[str, ...]


def measure_for(category: str, equipment: str | None) -> str:
    if category in {"cardio", "stretching"}:
        return "time"
    if equipment == "body only":
        return "reps"
    return "weight_reps"


def body_region_for(primary_muscles: list[str]) -> str:
    first = primary_muscles[0] if primary_muscles else ""
    if first in LOWER_BODY:
        return "lower"
    if first in CORE:
        return "core"
    return "upper"


def pattern_for(force: str | None, mechanic: str | None, category: str) -> str:
    """The dataset's `force` (push, pull, static) is the pattern when it has one. Without it we
    fall back to `mechanic` (compound or isolation), then to the category."""
    if force:
        return force
    if mechanic:
        return mechanic
    return "mobility" if category == "stretching" else "other"


def map_dataset_record(raw: dict[str, Any]) -> ExerciseRecord:
    """Turn one free-exercise-db record into ours. Pure, so it is easy to test."""
    primary = list(raw["primaryMuscles"])
    category = raw["category"]
    return ExerciseRecord(
        slug=raw["id"].lower(),
        name=raw["name"],
        category=category,
        equipment=EQUIPMENT_NAMES.get(raw["equipment"], raw["equipment"]),
        pattern=pattern_for(raw["force"], raw["mechanic"], category),
        body_region=body_region_for(primary),
        measure=measure_for(category, raw["equipment"]),
        is_unilateral=bool(UNILATERAL_NAME.search(raw["name"])),
        primary_muscles=primary,
        secondary_muscles=list(raw["secondaryMuscles"]),
        images=[f"{MEDIA_SUBDIR}/{path}" for path in raw["images"]],
        instructions=list(raw["instructions"]),
        source="free-exercise-db",
    )


def with_common_name(record: ExerciseRecord, override: NameOverride | None) -> ExerciseRecord:
    """Apply an override after mapping, so one-sidedness still comes from the imported name.

    A replaced name becomes the first alias, so searching for it still finds the exercise.
    """
    if override is None:
        return record
    name = override.name or record.name
    aliases = [*record.aliases, *override.aliases]
    if name != record.name:
        aliases.insert(0, record.name)
    return replace(record, name=name, aliases=list(dict.fromkeys(aliases)))


def _data_text(name: str) -> str:
    return resources.files("gymtracker.exercises").joinpath("data", name).read_text("utf-8")


def load_name_overrides() -> dict[str, NameOverride]:
    """Common names for imported exercises, by slug, from `data/dataset-names.yaml`."""
    overrides = {}
    for entry in yaml.safe_load(_data_text("dataset-names.yaml")):
        # A misspelt key (`alias:`) stays in the dict and makes NameOverride raise.
        values = {"name": None, "aliases": [], **entry}
        override = NameOverride(**{**values, "aliases": tuple(values["aliases"])})
        overrides[override.slug] = override
    return overrides


def load_custom_exercises() -> list[ExerciseRecord]:
    """The exercises we wrote ourselves: rehab and mobility, then common strength lifts."""
    return [
        ExerciseRecord(source="gymtracker", **entry)
        for name in ("custom-exercises.yaml", "strength-exercises.yaml")
        for entry in yaml.safe_load(_data_text(name))
    ]


def load_substitutions() -> list[SubstitutionRecord]:
    return [
        SubstitutionRecord(entry["from"], entry["to"], entry["reason"])
        for entry in yaml.safe_load(_data_text("substitutions.yaml"))
    ]


async def load_library(
    session: AsyncSession,
    dataset: list[dict[str, Any]],
    custom: list[ExerciseRecord],
    substitutions: list[SubstitutionRecord],
) -> None:
    """Upsert the shared library (all rows with no owner) in the caller's transaction."""
    overrides = load_name_overrides()
    imported = [map_dataset_record(raw) for raw in dataset]
    records = [with_common_name(record, overrides.get(record.slug)) for record in imported] + custom
    for record in records:
        await _upsert_exercise(session, record)
    shared = await session.execute(
        select(Exercise.slug, Exercise.id).where(Exercise.user_id.is_(None))
    )
    ids = {slug: exercise_id for slug, exercise_id in shared}
    for sub in substitutions:
        values = {"from_id": ids[sub.from_slug], "to_id": ids[sub.to_slug], "reason": sub.reason}
        statement = insert(ExerciseSubstitution).values(**values)
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=["from_id", "to_id"], set_={"reason": statement.excluded.reason}
            )
        )


async def _upsert_exercise(session: AsyncSession, record: ExerciseRecord) -> None:
    columns = {
        "category": record.category,
        "equipment": record.equipment,
        "pattern": record.pattern,
        "body_region": record.body_region,
        "measure": record.measure,
        "is_unilateral": record.is_unilateral,
        "primary_muscles": record.primary_muscles,
        "secondary_muscles": record.secondary_muscles,
        "body_areas": record.body_areas,
        "images": record.images,
        "source": record.source,
    }
    exercise_id = await session.scalar(
        insert(Exercise)
        .values(slug=record.slug, user_id=None, **columns)
        .on_conflict_do_update(
            index_elements=["slug"],
            set_=columns,
            where=Exercise.user_id.is_(None),  # never overwrite someone's custom exercise
        )
        .returning(Exercise.id)
    )
    texts = {
        "name": record.name,
        "aliases": record.aliases,
        "instructions": record.instructions,
        "cues": record.cues,
    }
    await session.execute(
        insert(ExerciseText)
        .values(exercise_id=exercise_id, lang=LANG, user_id=None, **texts)
        .on_conflict_do_update(index_elements=["exercise_id", "lang"], set_=texts)
    )


def _check_image_path(path: str) -> None:
    """Image paths come from a download, so they must stay inside the media directory."""
    if path.startswith("/") or ".." in Path(path).parts:
        raise ValueError(f"unsafe image path in dataset: {path!r}")


def _check_override_slugs(dataset: list[dict[str, Any]]) -> None:
    """A mistyped slug would otherwise rename nothing without a word."""
    slugs = {map_dataset_record(raw).slug for raw in dataset}
    unknown = sorted(set(load_name_overrides()) - slugs)
    if unknown:
        raise ValueError(f"dataset-names.yaml has slugs not in the dataset: {', '.join(unknown)}")


async def download_dataset(media_dir: Path, http: httpx2.AsyncClient) -> list[dict[str, Any]]:
    """Fetch the dataset JSON and any images not yet in `media_dir/free-exercise-db/`."""
    response = await http.get(DATASET_URL)
    response.raise_for_status()
    dataset: list[dict[str, Any]] = json.loads(response.text)

    target = media_dir / MEDIA_SUBDIR
    wanted = sorted({path for raw in dataset for path in raw["images"]})
    for path in wanted:
        _check_image_path(path)
    missing = [path for path in wanted if not (target / path).exists()]
    limit = asyncio.Semaphore(8)  # be polite to GitHub

    async def fetch(path: str) -> None:
        async with limit:
            image = await http.get(IMAGE_URL.format(path=path))
            image.raise_for_status()
        destination = target / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        # Write beside the target and rename, so an interrupted run never leaves a half image
        # that the "already present" check would trust.
        partial = destination.with_name(destination.name + ".part")
        partial.write_bytes(image.content)
        partial.replace(destination)

    await asyncio.gather(*(fetch(path) for path in missing))
    print(f"images: {len(wanted) - len(missing)} already present, {len(missing)} downloaded")
    return dataset


async def run(
    media_dir: Path, *, dataset_file: Path | None = None, owner_url: str | None = None
) -> None:
    """Download (or read `dataset_file`, offline and without images) and load the library."""
    if dataset_file is None:
        async with httpx2.AsyncClient(timeout=60, follow_redirects=True) as http:
            dataset = await download_dataset(media_dir, http)
        _check_override_slugs(dataset)  # not for `dataset_file`: a sample holds only some
    else:
        dataset = json.loads(dataset_file.read_text("utf-8"))
    engine = create_async_engine(async_url(owner_url or get_settings().database_owner_url))
    try:
        async with async_sessionmaker(engine)() as session, session.begin():
            await load_library(session, dataset, load_custom_exercises(), load_substitutions())
    finally:
        await engine.dispose()
    print(f"loaded {len(dataset)} free-exercise-db exercises and our own")


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed the shared exercise library.")
    parser.add_argument(
        "--media-dir", type=Path, default=Path("media"), help="where images are copied"
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        help="load this dataset JSON instead of downloading (no images); the e2e tests use it",
    )
    args = parser.parse_args()
    asyncio.run(run(args.media_dir, dataset_file=args.dataset))


if __name__ == "__main__":
    main()
