"""Exercise search, detail and custom exercises over the API."""

from typing import Any
from uuid import UUID

import httpx2
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from conftest import SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.exercises.models import Exercise
from gymtracker.exercises.routes import exercise_detail
from gymtracker.exercises.search import search_exercises
from gymtracker.exercises.seed import NameOverride, load_library
from gymtracker.users.export import RESERVED_NAMES, register_exporter
from gymtracker.users.models import User

pytestmark = pytest.mark.usefixtures("seeded_library")

CUSTOM = {
    "name": "Sled Drag",
    "equipment": "other",
    "body_region": "lower",
    "measure": "weight_reps",
    "primary_muscles": ["quadriceps"],
    "cues": ["Lean into the harness"],
}


async def names(http: httpx2.AsyncClient, **params: Any) -> list[str]:
    response = await http.get("/api/v1/exercises", params=params)
    assert response.status_code == 200, response.text
    return [row["name"] for row in response.json()]


async def test_search_prefix_beats_fuzzy(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    # The dataset has no exercise called exactly "Bench Press", so these are its equivalents:
    # a name that starts with "Bench Press" must beat names that only contain the word.
    found = await names(http, q="bench")
    assert found.index("Bench Press - Powerlifting") < found.index("Close-Grip Barbell Bench Press")
    assert "Barbell Squat" not in found  # unrelated entries are not returned at all


async def test_search_exact_name_first_and_typo_tolerant(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    assert (await names(http, q="plank"))[0] == "Plank"
    assert (await names(http, q="Pushups"))[0] == "Pushups"
    assert "Barbell Squat" in await names(http, q="barbel squta")  # trigram similarity


async def test_search_finds_our_own_strength_lifts(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    assert (await names(http, q="landmine press"))[0] == "Landmine Press"
    assert "Dumbbell Romanian Deadlift" in await names(http, q="db rdl")  # an alias


async def test_search_finds_aliases_and_ignores_punctuation(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    assert "Chin Tuck" in await names(http, q="neck retraction")  # an alias, not the name
    assert await names(http, q="%_\\") == []  # LIKE wildcards never match everything
    assert await names(http, q="!!!") == []


async def test_search_finds_a_renamed_exercise_by_new_and_old_name(
    signed_in_client: SignedInClient,
    owner_engine: AsyncEngine,
    sample_dataset: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    renamed = {"pushups": NameOverride("pushups", "Floor Press-Up", ())}
    monkeypatch.setattr("gymtracker.exercises.seed.load_name_overrides", lambda: renamed)
    async with async_sessionmaker(owner_engine)() as session, session.begin():
        await load_library(session, sample_dataset, [], [])
    http = await signed_in_client("a@example.org")

    assert (await names(http, q="floor press-up"))[0] == "Floor Press-Up"
    assert "Floor Press-Up" in await names(http, q="pushups")
    assert "Pushups" not in await names(http, q="pushups")


async def test_search_finds_an_imported_exercise_by_its_common_name(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    found = await names(http, q="45-degree back extension")
    assert found[0] == "Hyperextensions (Back Extensions)"


async def test_search_filters_by_muscle_and_equipment(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    chest = await names(http, muscle="chest")
    assert "Dumbbell Bench Press" in chest
    assert "Barbell Squat" not in chest
    assert all(name != "Barbell Squat" for name in await names(http, equipment="dumbbell"))
    both = await names(http, muscle="chest", equipment="dumbbell")
    assert "Dumbbell Bench Press" in both
    assert "Barbell Bench Press - Medium Grip" not in both  # barbell, not dumbbell
    two = await names(http, muscle=["chest", "quadriceps"], equipment="barbell")
    assert "Barbell Squat" in two
    assert "Barbell Bench Press - Medium Grip" in two
    assert await names(http, q="squat", muscle="chest") == []
    assert "Plank" in await names(http, pattern="static")


async def test_a_plans_exercises_come_by_slug_in_one_request(
    signed_in_client: SignedInClient,
) -> None:
    """Also with more of them than a search shows, and without the ones that are not there."""
    ada = await signed_in_client("a@example.org")
    ben = await signed_in_client("b@example.org")
    own = (await ada.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    everything = (await ada.get("/api/v1/exercises", params={"limit": 200})).json()
    many = [row["slug"] for row in everything][:60]
    assert len(many) == 60

    async def found(http: httpx2.AsyncClient, slugs: list[str]) -> set[str]:
        response = await http.get("/api/v1/exercises", params={"slug": slugs})
        assert response.status_code == 200, response.text
        return {row["slug"] for row in response.json()}

    assert await found(ada, many) == set(many)
    assert await found(ada, [own, "barbell_squat", "no-such-move"]) == {own, "barbell_squat"}
    assert await found(ben, [own, "barbell_squat"]) == {"barbell_squat"}  # Ada's stays hers
    too_many = await ada.get("/api/v1/exercises", params={"slug": ["barbell_squat"] * 101})
    assert too_many.status_code == 422


async def test_the_list_leaves_out_what_only_agents_get(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    [found] = (await http.get("/api/v1/exercises", params={"q": "db rdl"})).json()
    assert "aliases" not in found


async def test_muscles_and_equipment_lists(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    muscles = (await http.get("/api/v1/muscles")).json()
    assert "chest" in muscles
    assert muscles == sorted(set(muscles))
    equipment = (await http.get("/api/v1/equipment")).json()
    assert {"barbell", "dumbbell", "kettlebell", "none"} <= set(equipment)


async def test_detail_has_substitutions_with_reasons(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    detail = (await http.get("/api/v1/exercises/barbell_squat")).json()
    assert detail["name"] == "Barbell Squat"
    assert detail["instructions"]
    swaps = {swap["slug"]: swap for swap in detail["substitutions"]}
    assert {"goblet_squat", "leg_press", "spanish-squat"} <= set(swaps)
    assert swaps["spanish-squat"]["name"] == "Spanish Squat"
    assert swaps["goblet_squat"]["reason"]
    assert (await http.get("/api/v1/exercises/nope")).json()["error"][
        "code"
    ] == "exercise_not_found"


async def test_custom_exercise_lifecycle(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    created = await http.post("/api/v1/exercises", json=CUSTOM)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["slug"].startswith("custom-")
    assert len(body["slug"]) == len("custom-") + 8
    assert (body["source"], body["is_custom"], body["name"]) == ("user", True, "Sled Drag")

    assert "Sled Drag" in await names(http, q="sled")
    changed = await http.put(
        f"/api/v1/exercises/{body['slug']}", json={**CUSTOM, "name": "Sled Push"}
    )
    assert changed.status_code == 200
    assert changed.json()["name"] == "Sled Push"
    assert "Sled Push" in await names(http, q="sled")

    assert (await http.delete(f"/api/v1/exercises/{body['slug']}")).status_code == 204
    assert await names(http, q="sled") == []


async def test_custom_exercise_rejects_bad_input(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    for bad in (
        {**CUSTOM, "measure": "furlongs"},
        {**CUSTOM, "primary_muscles": []},
        {"name": "x"},
    ):
        response = await http.post("/api/v1/exercises", json=bad)
        assert response.status_code == 422


async def test_custom_exercise_private(signed_in_client: SignedInClient) -> None:
    a = await signed_in_client("a@example.org")
    b = await signed_in_client("b@example.org")
    slug = (await a.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]

    assert "Sled Drag" not in await names(b, q="sled")
    assert (await b.get(f"/api/v1/exercises/{slug}")).status_code == 404
    assert (await b.put(f"/api/v1/exercises/{slug}", json=CUSTOM)).status_code == 404
    assert (await b.delete(f"/api/v1/exercises/{slug}")).status_code == 404
    # A's exercise is untouched
    assert (await a.get(f"/api/v1/exercises/{slug}")).status_code == 200
    assert "Sled Drag" in await names(a, q="sled")


async def test_global_exercise_not_editable(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    for slug in ("barbell_squat", "dead-bug"):
        put = await http.put(f"/api/v1/exercises/{slug}", json=CUSTOM)
        assert put.status_code == 403
        assert put.json()["error"]["code"] == "not_editable"
        assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 403
    assert "Barbell Squat" in await names(http, q="barbell squat")


def test_requires_sign_in(client: TestClient) -> None:
    assert client.get("/api/v1/exercises").status_code == 401
    assert client.get("/api/v1/exercises/barbell_squat").status_code == 401
    assert client.get("/api/v1/muscles").status_code == 401


async def test_export_contains_only_own_custom_exercises(signed_in_client: SignedInClient) -> None:
    a = await signed_in_client("a@example.org")
    b = await signed_in_client("b@example.org")
    await a.post("/api/v1/exercises", json=CUSTOM)
    await b.post("/api/v1/exercises", json={**CUSTOM, "name": "Prowler Push"})
    exported = (await a.post("/api/v1/me/export")).json()
    assert [row["name"] for row in exported["custom_exercises"]] == ["Sled Drag"]


def test_exporters_cannot_take_reserved_names() -> None:
    async def nothing(_: Any) -> list[dict[str, Any]]:
        return []

    for name in RESERVED_NAMES:
        with pytest.raises(ValueError, match="reserved"):
            register_exporter(name, nothing)
    assert {"user", "settings", "exported_at"} == RESERVED_NAMES


async def test_other_language_falls_back_to_english(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("a@example.org")
    slug = (await http.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    # The only text of a custom exercise is English, whatever language is asked for.
    async with user_db(await user_id_of(owner_engine, "a@example.org")) as db:
        found = await search_exercises(
            db, q="squat", muscles=[], equipment=[], pattern=None, lang="uk"
        )
        assert "Barbell Squat" in [row.name for row in found]
        mine = await search_exercises(
            db, q="sled", muscles=[], equipment=[], pattern=None, lang="uk"
        )
        assert [row.name for row in mine] == ["Sled Drag"]
        exercise = await db.scalar(select(Exercise).where(Exercise.slug == slug))
        assert exercise is not None
        detail = await exercise_detail(db, exercise, "uk")
        assert detail.name == "Sled Drag"
        squat = await db.scalar(select(Exercise).where(Exercise.slug == "barbell_squat"))
        assert squat is not None
        swaps = (await exercise_detail(db, squat, "uk")).substitutions
        assert "Goblet Squat" in [swap.name for swap in swaps]
        assert all(swap.reason for swap in swaps)


async def user_id_of(owner_engine: AsyncEngine, email: str) -> UUID:
    async with owner_engine.connect() as conn:
        found = await conn.scalar(select(User.id).where(User.email == email))
    assert found is not None
    return found


async def test_muscle_filter_matches_secondary_muscles(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    # Bench presses train triceps as a secondary muscle; the filter offers every listed muscle.
    assert "Dumbbell Bench Press" in await names(http, muscle="triceps")
    assert "Barbell Squat" not in await names(http, muscle="triceps")
