"""The short list of all exercises that the phone keeps for Swap and Add (adjust-today §7)."""

from decimal import Decimal
from typing import Any

import httpx2
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import SignedInClient
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    log_session,
    plan_document,
    prepare,
    session_payload,
    set_payload,
    sync,
)

LIST = "/api/v1/workouts/exercises"
CUSTOM = {
    "name": "Sled drag",
    "equipment": "other",
    "body_region": "lower",
    "measure": "distance",
    "primary_muscles": ["quadriceps"],
}


async def exercise_list(http: httpx2.AsyncClient) -> dict[str, Any]:
    response = await http.get(LIST)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def listed(http: httpx2.AsyncClient, slug: str) -> dict[str, Any]:
    exercises = (await exercise_list(http))["exercises"]
    found: dict[str, Any] = next(e for e in exercises if e["slug"] == slug)
    return found


async def test_the_list_has_shared_and_own_exercises_in_short_form(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    created = await http.post("/api/v1/exercises", json=CUSTOM)
    assert created.status_code == 201, created.text

    exercises = (await exercise_list(http))["exercises"]

    by_slug = {e["slug"]: e for e in exercises}
    assert len(by_slug) == len(exercises)  # each once, whatever languages it is written in
    assert set(by_slug[SQUAT]) == {
        "slug",
        "name",
        "aliases",
        "equipment",
        "measure",
        "is_unilateral",
        "primary_muscles",
        "secondary_muscles",
        "images",
        "is_custom",
        "step_kg",
        "pace",
        "done",
    }
    assert by_slug[SQUAT]["is_custom"] is False
    own = by_slug[created.json()["slug"]]
    assert (own["name"], own["is_custom"], own["measure"]) == ("Sled drag", True, "distance")
    # The whole library, not one page of the search.
    searched = (await http.get("/api/v1/exercises", params={"limit": 50})).json()
    assert {e["slug"] for e in searched} <= set(by_slug)
    names = [e["name"].lower() for e in exercises]
    assert names.index("sled drag") > 0 and len(names) > 5


async def test_an_exercise_done_has_last_time_bests_step_and_held(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    session = session_payload(plan, started_at=MONDAY)
    sets = [
        set_payload(session["id"], index=n, kg="60", reps=8 - n, started_at=MONDAY, pain=pain)
        for n, pain in enumerate([None, 6])
    ]
    assert (await sync(http, [session], sets))["rejected"] == []

    squat = await listed(http, SQUAT)

    prepared = await prepare(http, plan["id"], "day-a")
    item = next(i for i in prepared["items"] if i["item_id"] == "a-squat")
    assert squat["done"]["last"] == item["last"]
    assert [s["pain"] for s in squat["done"]["last"]["sets"]] == [None, 6]
    assert squat["done"]["marks"] == item["marks"]
    assert squat["step_kg"] == item["step_kg"]
    assert squat["done"]["held"] == "pain"
    assert (await exercise_list(http))["stacks"] == prepared["stacks"]
    assert [s["session_id"] for s in prepared["stacks"]] == [session["id"]]


async def test_an_exercise_never_done_has_no_history(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8)], status="active")  # still going on

    for slug in (SQUAT, ROW):
        exercise = await listed(http, slug)
        assert exercise["done"] is None
        assert exercise["pace"] is None
        assert Decimal(exercise["step_kg"]) > 0
    assert (await exercise_list(http))["stacks"] == []


async def test_without_a_followed_plan_nothing_is_held(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    await sync(http, [session], [set_payload(session["id"], started_at=MONDAY, pain=6)])

    assert (await listed(http, SQUAT))["done"]["held"] is None


async def test_held_for_pain_goes_when_consent_is_withdrawn(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    session = session_payload(plan, started_at=MONDAY)
    await sync(http, [session], [set_payload(session["id"], started_at=MONDAY, pain=6)])
    assert (await listed(http, SQUAT))["done"]["held"] == "pain"

    await http.delete("/api/v1/me/consent/health")

    done = (await listed(http, SQUAT))["done"]
    assert done["held"] is None
    assert [s["pain"] for s in done["last"]["sets"]] == [None]


async def test_the_learned_pace_is_listed(
    signed_in_client: SignedInClient, seeded_library: None, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    me = (await http.get("/api/v1/auth/me")).json()
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO time_corrections (user_id, exercise_slug, ratios)"
                " VALUES (:user, :slug, ARRAY[1.2, 1.2, 1.2, 1.2, 1.2])"
            ),
            {"user": me["id"], "slug": SQUAT},
        )

    assert (await listed(http, SQUAT))["pace"] == 1.2
    assert (await listed(http, ROW))["pace"] is None


async def test_the_number_of_queries_does_not_grow_with_the_library(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    await log_session(http, plan, MONDAY, [("60", 8)])
    await exercise_list(http)

    with counted_queries() as before:
        fewer = await exercise_list(http)
    for n in range(5):
        created = await http.post("/api/v1/exercises", json={**CUSTOM, "name": f"Drag {n}"})
        assert created.status_code == 201, created.text
    with counted_queries() as after:
        more = await exercise_list(http)

    assert len(more["exercises"]) == len(fewer["exercises"]) + 5
    assert len(after) == len(before)


async def test_prepare_says_the_pace_settings(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    prepared = await prepare(http, plan["id"], "day-a")

    assert prepared["pace"] == {"seconds_per_rep": 3.0, "setup_s": 60}
