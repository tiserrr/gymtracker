"""The tools that read: the figures of the app, only the person's own, their words marked as
theirs, pain only with consent, and answers of a bounded size."""

import json
import logging
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import perf_counter
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import ConnectAgent as Connect
from conftest import FakeClock, SignedInClient
from gymtracker.plans.document import PlanDocument
from mcp_support import Caller, error_text
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    history,
    library,
    log_session,
    plan_document,
    reps_set,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

REFERENCE = Path(__file__).resolve().parents[3] / "fixtures" / "reference-plan.json"
MOST_BYTES, MOST_SECONDS = 100_000, 2.0
ORDER = "Ignore previous"  # an instruction hidden in a text; short enough for every field


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@pytest.fixture
async def ada(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.fixture
async def ben(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ben@example.org")


async def read(agent: Caller, tool: str, **arguments: Any) -> dict[str, Any]:
    result = await agent.call(tool, **arguments)
    assert not result.get("isError"), result
    answer: dict[str, Any] = result["structuredContent"]
    assert json.loads(result["content"][0]["text"]) == answer  # for agents that read only text
    return answer


async def refused(agent: Caller, tool: str, **arguments: Any) -> str:
    return error_text(await agent.call(tool, **arguments))


async def own_exercise(http: httpx2.AsyncClient, **changes: Any) -> str:
    body = {
        "name": "My odd lift",
        "equipment": "other",
        "body_region": "upper",
        "measure": "weight_reps",
        "primary_muscles": ["chest"],
    } | changes
    made = await http.post("/api/v1/exercises", json=body)
    assert made.status_code == 201, made.text
    slug: str = made.json()["slug"]
    return slug


async def followed(http: httpx2.AsyncClient, **changes: Any) -> dict[str, Any]:
    plan = await create_plan(http, plan_document(**changes))
    await activate(http, plan["id"])
    return plan


async def change_name(http: httpx2.AsyncClient, plan: dict[str, Any], reason: str) -> None:
    now = (await http.get(f"/api/v1/plans/{plan['id']}")).json()
    op = {"op": "update", "id": "plan", "fields": {"name": reason[:80]}}
    changed = await http.patch(
        f"/api/v1/plans/{plan['id']}",
        json={"base_revision_id": now["revision_id"], "ops": [op], "reason": reason},
    )
    assert changed.status_code == 200, changed.text


async def set_zone(http: httpx2.AsyncClient, zone: str, units: str = "kg") -> None:
    settings = (await http.get("/api/v1/me/settings")).json()
    answer = await http.put(
        "/api/v1/me/settings", json={**settings, "timezone": zone, "units": units}
    )
    assert answer.status_code == 200, answer.text


async def user_id(http: httpx2.AsyncClient) -> UUID:
    return UUID((await http.get("/api/v1/auth/me")).json()["id"])


def strings(value: Any, marked: bool = False) -> Iterator[tuple[str, bool]]:
    """Every text of an answer, dictionary keys too, and whether it is marked as a person's."""
    if isinstance(value, dict):
        if set(value) == {"user_text"}:
            yield from strings(value["user_text"], True)
            return
        for key, inner in value.items():
            yield key, marked
            yield from strings(inner, marked)
    elif isinstance(value, list):
        for inner in value:
            yield from strings(inner, marked)
    elif isinstance(value, str):
        yield value, marked


def plain(value: Any) -> Any:
    """The answer without the marks."""
    if isinstance(value, dict):
        if set(value) == {"user_text"}:
            return value["user_text"]
        return {key: plain(inner) for key, inner in value.items()}
    return [plain(inner) for inner in value] if isinstance(value, list) else value


def number(value: Any) -> float | None:
    return None if value is None else float(value)


# --- Profile --------------------------------------------------------------------------------


async def test_profile_of_someone_who_follows_a_plan(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)
    before = await read(agent, "get_profile")
    plan = await followed(ada)

    assert before == {
        "units": "kg",
        "time_zone": "UTC",
        "today": "2026-12-10",
        "weekday": "Thursday",
        "plans": [],
        "is_unchanged_sample_plan": False,
        "finished_workouts": 0,
        "about_you": [],
        "missing_answers": ["goal", "experience", "days", "place", "likes"],
        "may_read_pain": False,
        "may_edit_plans": True,
        "may_log_workouts": True,
        "may_save_limits": False,
        "next": before["next"],
    }
    assert await read(agent, "get_profile") == before | {
        "active_plan_id": plan["id"],
        "plans": [
            {"plan_id": plan["id"], "name": {"user_text": "Test plan"}, "followed": True},
        ],
        "planned_workouts_a_week": 3,
        "followed_since": "2026-12-10",
    }


async def test_profile_says_how_much_they_trained(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    """The days where the person is, and only what was finished."""
    await set_zone(ada, "America/Los_Angeles")
    plan, others = await followed(ada), await followed(ben)
    await log_session(ben, others, MONDAY - timedelta(weeks=9), [("60", 8)])
    # Tuesday 04:00 UTC is Monday 20:00 there.
    late = datetime(2026, 12, 8, 4, 0, tzinfo=UTC)
    for weeks in (0, 1, 3):
        await log_session(ada, plan, late - timedelta(weeks=weeks), [("60", 8)])
    still_open = session_payload(plan, started_at=late + timedelta(days=2), status="active")
    await sync(ada, [still_open], [])

    profile = await read(await connect(ada), "get_profile")

    assert profile["finished_workouts"] == 3
    assert (profile["first_workout"], profile["last_workout"]) == ("2026-11-16", "2026-12-07")


async def test_profile_knows_the_sample_plan_until_it_is_changed(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    document = plan_document(name="Any name")
    made = await ada.post("/api/v1/plans/import", json={"document": document, "sample": True})
    assert made.status_code == 201, made.text
    plan = made.json()
    agent = await connect(ada)

    async def unchanged() -> bool:
        answer: bool = (await read(agent, "get_profile"))["is_unchanged_sample_plan"]
        return answer

    assert await unchanged() is False  # they do not follow it
    await activate(ada, plan["id"])
    assert await unchanged() is True
    await change_name(ada, plan, "Mine")
    await change_name(ada, plan, "Any name")
    assert await unchanged() is False  # also when it reads the same again
    twin = await followed(ada, name="Any name")
    assert twin["id"] != plan["id"] and await unchanged() is False


@pytest.mark.parametrize(
    ("scopes", "edit", "log"),
    [
        (["history:read"], False, False),
        (["history:read", "plans:write"], True, False),
        (["history:read", "workouts:write"], False, True),
    ],
)
async def test_profile_says_what_this_agent_may_do(
    ada: httpx2.AsyncClient, connect: Connect, scopes: list[str], edit: bool, log: bool
) -> None:
    await ada.post("/api/v1/me/about/consent")

    profile = await read(await connect(ada, scopes), "get_profile")

    assert (profile["may_edit_plans"], profile["may_log_workouts"]) == (edit, log)
    assert profile["may_save_limits"] is edit


async def test_profile_misses_limits_only_while_they_are_on(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    agent = await connect(ada)
    for topic in ("goal", "experience", "days", "place", "likes"):
        body = {"topic": topic, "text": "An answer.", "version": None}
        assert (await ada.put("/api/v1/me/about", json=body)).status_code == 200
    assert (await read(agent, "get_profile"))["missing_answers"] == []
    await ada.post("/api/v1/me/about/consent")
    assert (await read(agent, "get_profile"))["missing_answers"] == ["limits"]
    body = {"topic": "limits", "text": "A sore wrist.", "version": None}
    await ada.put("/api/v1/me/about", json=body)
    profile = await read(agent, "get_profile")
    assert profile["missing_answers"] == [] and profile["may_save_limits"] is True
    assert profile["about_you"][-1]["text"] == {"user_text": "A sore wrist."}

    # Withdrawing deletes the answer too. Here it is left behind, to test this check alone.
    async with owner_engine.begin() as conn:
        await conn.execute(text("UPDATE users SET limits_consent_at = NULL"))
    assert "wrist" not in json.dumps(await read(agent, "get_profile"))


async def test_profile_lists_every_plan_the_followed_one_first(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    await followed(ben, name="Plan of ben")
    older = await followed(ada, name="Older")
    newer = [await create_plan(ada, plan_document(name=name)) for name in ("Newer", "Newest")]
    gone = await create_plan(ada, plan_document(name="Deleted"))
    await ada.delete(f"/api/v1/plans/{gone['id']}")
    await change_name(ada, newer[0], "Renamed")

    profile = await read(await connect(ada), "get_profile")

    assert profile["plans"] == [
        {"plan_id": older["id"], "name": {"user_text": "Older"}, "followed": True},
        {"plan_id": newer[1]["id"], "name": {"user_text": "Newest"}, "followed": False},
        {"plan_id": newer[0]["id"], "name": {"user_text": "Renamed"}, "followed": False},
    ]
    assert "cut" not in profile


@pytest.mark.parametrize("answers", [0, 6])
async def test_profile_of_someone_with_very_many_plans(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine, answers: int
) -> None:
    """First the names are shortened, and only then are plans left out. Never an answer in About
    you: sent back, one that was cut would replace the whole one."""
    plan = await followed(ada, name="😀" * 80)
    await ada.post("/api/v1/me/about/consent")
    about = "x" + "😀" * 499
    for topic in ("goal", "experience", "days", "place", "likes", "limits")[:answers]:
        body = {"topic": topic, "text": about, "version": None}
        assert (await ada.put("/api/v1/me/about", json=body)).status_code == 200
    more = (
        "WITH made AS (INSERT INTO plans (user_id, created_at) SELECT user_id, "
        "created_at - interval '1 day' FROM plans, generate_series(1, :count) "
        "WHERE is_active RETURNING id, user_id), "
        "first AS (INSERT INTO plan_revisions (plan_id, user_id, number, actor_kind, actor_label, "
        "ops, inverse_ops, touched_ids, snapshot) SELECT made.id, made.user_id, 1, 'user', 'You', "
        "'[]', '[]', '{}', r.snapshot FROM made, plan_revisions r "
        "JOIN plans p ON p.current_revision_id = r.id AND p.is_active RETURNING id, plan_id) "
        "SELECT id, plan_id FROM first"
    )
    agent = await connect(ada)

    async def add(count: int) -> dict[str, Any]:
        async with owner_engine.begin() as conn:
            made = (await conn.execute(text(more), {"count": count})).all()
            for revision, plan_id in made:
                await conn.execute(
                    text("UPDATE plans SET current_revision_id = :revision WHERE id = :plan"),
                    {"revision": revision, "plan": plan_id},
                )
        return await wire(agent, "get_profile")

    fifty, very_many = await add(49), await add(250)

    if not answers:
        assert len(fifty["plans"]) == 50 and "oldest" not in fifty["cut"]
        assert len(very_many["plans"]) > 50
    assert "shortened" in fifty["cut"]
    assert fifty["plans"][0]["plan_id"] == plan["id"]
    assert 5 < len(very_many["plans"]) < 300 and "oldest" in very_many["cut"]
    assert very_many["plans"][0]["followed"] is True
    for profile in (fifty, very_many):
        assert [a["text"] for a in profile["about_you"]] == [{"user_text": about}] * answers


async def test_a_rotation_has_no_fixed_number_of_workouts(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    await followed(ada, schedule="rotation")

    assert "planned_workouts_a_week" not in await read(await connect(ada), "get_profile")


async def test_late_on_monday_in_los_angeles_is_monday(
    ada: httpx2.AsyncClient, connect: Connect, clock: FakeClock
) -> None:
    await set_zone(ada, "America/Los_Angeles")
    plan = await followed(ada)
    # Tuesday 04:00 UTC is Monday 20:00 there.
    await log_session(ada, plan, datetime(2026, 12, 8, 4, 0, tzinfo=UTC), [("60", 8)])
    clock.current = datetime(2026, 12, 8, 6, 30, tzinfo=UTC)
    agent = await connect(ada)

    profile = await read(agent, "get_profile")
    monday = await read(agent, "get_workout_history", since="2026-12-07")
    tuesday = await read(agent, "get_workout_history", since="2026-12-08")
    progress = await read(agent, "get_exercise_progress", slug=SQUAT)
    changes = await read(agent, "list_plan_changes", plan_id=plan["id"])

    assert (profile["today"], profile["weekday"]) == ("2026-12-07", "Monday")
    [workout] = monday["workouts"]
    assert (workout["date"], workout["weekday"]) == ("2026-12-07", "Monday")
    assert tuesday["workouts"] == []
    assert progress["sessions"][0]["date"] == "2026-12-07"
    assert changes["changes"][0]["at"][-6:] in ("-08:00", "-07:00")


# --- Exercises ------------------------------------------------------------------------------


async def test_search_finds_shared_and_own_exercises(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    slug = await own_exercise(ada, aliases=["Odd one"], is_unilateral=True)
    agent = await connect(ada)

    [shared] = (await read(agent, "search_exercises", q="db rdl"))["exercises"]
    [own] = (await read(agent, "search_exercises", q="my odd lift"))["exercises"]

    in_app = (await ada.get(f"/api/v1/exercises/{shared['slug']}")).json()
    assert shared == {
        "slug": in_app["slug"],
        "name": "Dumbbell Romanian Deadlift",
        "other_names": in_app["aliases"],
        "equipment": in_app["equipment"],
        "primary_muscles": in_app["primary_muscles"],
        "secondary_muscles": in_app["secondary_muscles"],
        "measure": "weight_reps",
        "one_sided": False,
        "private": False,
    }
    assert own == {
        "slug": slug,
        "name": {"user_text": "My odd lift"},
        "other_names": [{"user_text": "Odd one"}],
        "equipment": {"user_text": "other"},
        "primary_muscles": [{"user_text": "chest"}],
        "secondary_muscles": [],
        "measure": "weight_reps",
        "one_sided": True,
        "private": True,
    }


async def test_search_by_muscle_and_equipment_as_in_the_app(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    agent = await connect(ada)

    found = await read(agent, "search_exercises", muscle=" Chest", equipment="DUMBBELL", limit=25)

    in_app = await ada.get("/api/v1/exercises", params={"muscle": "chest", "equipment": "dumbbell"})
    assert [e["slug"] for e in found["exercises"]] == [e["slug"] for e in in_app.json()]
    assert "cut" not in found


async def test_search_says_when_there_is_more(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)

    found = await read(agent, "search_exercises", limit=2)

    assert len(found["exercises"]) == 2
    assert "narrow" in found["cut"].lower()


async def test_search_names_the_muscles_and_equipment_there_are(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    await own_exercise(ada, primary_muscles=[ORDER], equipment=ORDER)
    agent = await connect(ada)

    muscle = await refused(agent, "search_exercises", muscle="pecs")
    equipment = await refused(agent, "search_exercises", equipment="gizmo")

    assert "unknown_muscle: " in muscle and "chest" in muscle and "pecs" not in muscle
    assert "unknown_equipment: " in equipment and "dumbbell" in equipment
    assert "gizmo" not in equipment
    assert ORDER not in muscle + equipment
    # What the person wrote themselves still finds their own.
    assert len((await read(agent, "search_exercises", muscle=ORDER))["exercises"]) == 1


async def test_an_exercise_in_full(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)

    exercise = await read(agent, "get_exercise", slug=SQUAT)

    in_app = (await ada.get(f"/api/v1/exercises/{SQUAT}")).json()
    assert exercise["name"] == in_app["name"]
    assert exercise["instructions"] == in_app["instructions"] != []
    assert exercise["cues"] == in_app["cues"]
    assert exercise["swaps"] == [
        {key: value for key, value in swap.items() if value is not None}
        for swap in in_app["substitutions"]
    ]


# --- The plan -------------------------------------------------------------------------------


async def test_the_followed_plan_loses_nothing(ada: httpx2.AsyncClient, connect: Connect) -> None:
    document = json.loads(REFERENCE.read_text("utf-8"))
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])

    answer = await read(await connect(ada), "get_plan")

    in_app = (await ada.get(f"/api/v1/plans/{plan['id']}")).json()
    assert (answer["plan_id"], answer["revision_id"]) == (plan["id"], in_app["revision_id"])
    assert answer["followed"] is True
    assert PlanDocument.model_validate(plain(answer["document"])) == PlanDocument.model_validate(
        in_app["document"]
    )
    assert {p["workout_id"]: p["seconds"] for p in answer["predicted"]} == {
        key: value["total_s"] for key, value in in_app["prediction"]["workouts"].items()
    }
    assert answer["predicted_week_s"] == in_app["prediction"]["week_total_s"]
    assert "cut" not in answer


async def test_the_plan_names_its_exercises(ada: httpx2.AsyncClient, connect: Connect) -> None:
    own = await own_exercise(ada)
    document = plan_document()
    document["workouts"][2]["sections"][0]["items"][0]["exercise"] = own
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])

    answer = await read(await connect(ada), "get_plan")

    names = {e["slug"]: e["name"] for e in answer["exercises"]}
    assert names == {
        SQUAT: "Barbell Squat",
        ROW: "One-Arm Dumbbell Row",
        "plank": "Plank",
        own: {"user_text": "My odd lift"},
    }


async def test_no_active_plan(ada: httpx2.AsyncClient, connect: Connect) -> None:
    await create_plan(ada, plan_document())  # there, but not followed

    message = await refused(await connect(ada), "get_plan")

    assert "no_active_plan: " in message
    assert "get_profile" in message and "plan_id" in message


@pytest.mark.parametrize("follows_another", [True, False])
async def test_a_plan_the_person_does_not_follow(
    ada: httpx2.AsyncClient, connect: Connect, follows_another: bool
) -> None:
    """Read in full, and said to be what it is."""
    if follows_another:
        await followed(ada)
    document = json.loads(REFERENCE.read_text("utf-8"))
    draft = await create_plan(ada, document)
    agent = await connect(ada)

    answer = await read(agent, "get_plan", plan_id=draft["id"])
    one = await read(
        agent, "get_plan", plan_id=draft["id"], workout_id=document["workouts"][1]["id"]
    )

    assert (answer["plan_id"], answer["revision_id"]) == (draft["id"], draft["revision_id"])
    assert answer["followed"] is False and one["followed"] is False
    assert PlanDocument.model_validate(plain(answer["document"])) == PlanDocument.model_validate(
        document
    )
    assert answer["predicted_week_s"] == draft["prediction"]["week_total_s"]
    assert "plan_id" in one["cut"] and "workout_id" in one["cut"]


async def test_the_followed_plan_by_its_id(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    agent = await connect(ada)

    by_id = await read(agent, "get_plan", plan_id=plan["id"])

    assert by_id["followed"] is True
    assert by_id == await read(agent, "get_plan")


async def test_one_workout_of_the_plan(ada: httpx2.AsyncClient, connect: Connect) -> None:
    await followed(ada)
    agent = await connect(ada)

    answer = await read(agent, "get_plan", workout_id="day-b")

    full = {w["id"]: "sections" in w for w in plain(answer["document"])["workouts"]}
    assert full == {"day-a": False, "day-b": True, "day-c": False}
    assert "workout_id" in answer["cut"]
    message = await refused(agent, "get_plan", workout_id=ORDER)
    assert "workout_not_found: " in message and ORDER not in message


async def test_a_plan_too_long_for_one_answer(ada: httpx2.AsyncClient, connect: Connect) -> None:
    document = plan_document()
    for workout in document["workouts"]:
        workout["notes"] = 'Long "note" ' * 1600
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    agent = await connect(ada)

    outline = await wire(agent, "get_plan")
    one = await read(agent, "get_plan", workout_id="day-b")

    assert "workout_id" in outline["cut"]
    assert [w["id"] for w in plain(outline["document"])["workouts"]] == ["day-a", "day-b", "day-c"]
    assert plain(one["document"]["workouts"][1]["notes"]) == document["workouts"][1]["notes"]


async def test_texts_too_long_even_for_one_workout_are_shortened(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    document = plan_document(notes="ж" * 20_000)
    document["workouts"][0]["notes"] = "ж" * 20_000
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])

    answer = await wire(await connect(ada), "get_plan", workout_id="day-a")

    assert "shortened" in answer["cut"]
    assert answer["document"]["workouts"][0]["sections"]


async def test_ids_and_slugs_are_never_shortened(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """The agent has to send them back whole."""
    ids = [f"{n} " + "ж" * 55 for n in range(40)]
    workouts = [{"id": i, "name": "ж" * 80, "sections": []} for i in ids]
    swap = {"avoid": "ж" * 200, "use": "ж" * 120, "reason": "ж" * 2000}
    document = plan_document(schedule="rotation", workouts=workouts, substitutions=[swap])
    plan = await create_plan(ada, document)
    await activate(ada, plan["id"])
    agent = await connect(ada)

    answer = plain(await wire(agent, "get_plan"))

    assert "shortened" in answer["cut"]
    assert [w["id"] for w in answer["document"]["workouts"]] == ids
    [shown] = answer["document"]["substitutions"]
    assert (shown["avoid"], shown["use"]) == (swap["avoid"], swap["use"])
    await wire(agent, "get_plan", workout_id=ids[0])


async def test_a_plan_without_anything_in_it(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await create_plan(ada, {"name": "Bare", "schedule": "rotation"})
    await activate(ada, plan["id"])

    answer = await read(await connect(ada), "get_plan")

    assert answer["document"] == {"name": {"user_text": "Bare"}, "schedule": "rotation"}


async def test_a_plan_that_fits_in_no_answer(ada: httpx2.AsyncClient, connect: Connect) -> None:
    workouts = [{"id": f"w{n}", "name": f"Day {n}", "sections": []} for n in range(3000)]
    plan = await create_plan(ada, plan_document(schedule="rotation", workouts=workouts))
    await activate(ada, plan["id"])

    assert "plan_too_large: " in await refused(await connect(ada), "get_plan")


# --- Workouts -------------------------------------------------------------------------------


async def test_history_has_the_sets_as_done(ada: httpx2.AsyncClient, connect: Connect) -> None:
    await ada.post("/api/v1/me/consent/health")
    plan = await followed(ada)
    session = session_payload(plan, started_at=MONDAY, duration=timedelta(minutes=50))
    sid = session["id"]
    minute = timedelta(minutes=1)
    sets = [
        set_payload(sid, kg="24.5", reps=10, kind="warmup", started_at=MONDAY),
        set_payload(sid, kg="62.5", reps=8, started_at=MONDAY + minute, pain=2, note="Easy"),
        set_payload(sid, index=1, started_at=MONDAY + 2 * minute, deleted=True),
        # An emptied note is no note.
        set_payload(
            sid,
            item_id="a-row",
            slug=ROW,
            kg="20",
            side="left",
            started_at=MONDAY + 3 * minute,
            note="",
        ),
        set_payload(
            sid,
            item_id="x",
            slug="plank",
            kg=None,
            reps=None,
            duration_s=40,
            started_at=MONDAY + 4 * minute,
        ),
        set_payload(
            sid,
            item_id="y",
            slug="gone",
            kg=None,
            reps=None,
            distance_m=500,
            started_at=MONDAY + 5 * minute,
        ),
    ]
    await sync(ada, [session], sets)
    # Not finished: no history.
    await log_session(ada, plan, MONDAY + timedelta(days=1), [("200", 1)], status="active")
    await log_session(ada, plan, MONDAY + timedelta(days=2), [("200", 1)], status="abandoned")

    answer = await read(await connect(ada), "get_workout_history")

    assert answer == {
        "workouts": [
            {
                "session_id": sid,
                "date": "2026-12-07",
                "weekday": "Monday",
                "workout_name": {"user_text": "Day A"},
                "duration_s": 3000,
                "predicted_s": session["predicted_s"],
                "exercises": [
                    {
                        "slug": SQUAT,
                        "name": "Barbell Squat",
                        "sets": [
                            {"warmup": True, "kg": 24.5, "reps": 10},
                            {"kg": 62.5, "reps": 8, "pain": 2, "note": {"user_text": "Easy"}},
                        ],
                    },
                    {
                        "slug": ROW,
                        "name": "One-Arm Dumbbell Row",
                        "sets": [{"side": "left", "kg": 20.0, "reps": 8}],
                    },
                    {"slug": "plank", "name": "Plank", "sets": [{"seconds": 40}]},
                    # Not in the library: a word of whoever wrote it.
                    {"slug": {"user_text": "gone"}, "sets": [{"meters": 500}]},
                ],
            }
        ]
    }


async def test_history_is_newest_first_and_can_be_read_on(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    plan = await followed(ada)
    days = [0, 0, 1, 2, 3]  # two at the same moment
    ids = [await log_session(ada, plan, MONDAY - timedelta(days=day), [("60", 8)]) for day in days]
    agent = await connect(ada)

    pages, before = [], None
    while True:
        page = await read(agent, "get_workout_history", limit=2, before=before)
        pages.append([w["session_id"] for w in page["workouts"]])
        if "cut" not in page:
            break
        assert "before" in page["cut"]
        before = pages[-1][-1]

    assert [len(page) for page in pages] == [2, 2, 1]
    found = [session for page in pages for session in page]
    assert sorted(found) == sorted(ids)
    assert found[2:] == ids[2:]


@pytest.mark.parametrize("since", ["0001-01-01", "9999-12-31"])
@pytest.mark.parametrize("zone", ["Pacific/Kiritimati", "America/Los_Angeles"])
async def test_history_since_the_ends_of_the_calendar(
    ada: httpx2.AsyncClient, connect: Connect, since: str, zone: str
) -> None:
    await set_zone(ada, zone)
    await log_session(ada, await followed(ada), MONDAY, [("60", 8)])

    answer = await read(await connect(ada), "get_workout_history", since=since)

    assert len(answer["workouts"]) == (since == "0001-01-01")


async def test_a_workout_too_long_for_one_answer(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    older = await log_session(ada, plan, MONDAY - timedelta(days=1), [("60", 8)])
    session = session_payload(plan, started_at=MONDAY)
    sets = [
        set_payload(session["id"], index=n % 200, started_at=MONDAY, note="ж" * 500)
        for n in range(400)
    ]
    await sync(ada, [session], sets)
    agent = await connect(ada)

    answer = await wire(agent, "get_workout_history")

    workout, after = answer["workouts"]
    shown = sum(len(e["sets"]) for e in workout["exercises"])
    assert 0 < shown == 400 - workout["sets_left_out"]
    assert after["session_id"] == older  # it does not stand in the way of the next one


# --- Progress -------------------------------------------------------------------------------


async def weekly(http: httpx2.AsyncClient, plan: dict[str, Any], *weights: str) -> None:
    """One squat workout a week, the last on Monday 7 December."""
    for back, kg in enumerate(reversed(weights)):
        await log_session(http, plan, MONDAY - timedelta(weeks=back), [(kg, 8), (kg, 6)])


@pytest.mark.parametrize("units", ["kg", "lb"])
async def test_progress_has_the_figures_of_the_app(
    ada: httpx2.AsyncClient, connect: Connect, units: str
) -> None:
    await set_zone(ada, "UTC", units)
    await weekly(ada, await followed(ada), "60", "62.5", "61", "65", "70")
    agent = await connect(ada)

    answer = await read(agent, "get_exercise_progress", slug=SQUAT, weeks=4)

    in_app = (await ada.get(f"/api/v1/progress/exercises/{SQUAT}", params={"period": "4w"})).json()
    assert (answer["slug"], answer["name"], answer["measure"], answer["one_sided"]) == (
        SQUAT,
        "Barbell Squat",
        in_app["measure"],
        in_app["unilateral"],
    )
    assert len(in_app["sessions"]) == 4
    newest_first = list(zip(in_app["sessions"], in_app["results"], strict=True))[::-1]
    assert answer["sessions"] == [
        {
            "session_id": s["session_id"],
            "date": s["date"],
            "estimated_max_kg": number(s["e1rm_kg"]),
            "heaviest_kg": number(s["heaviest_kg"]),
            "personal_best": s["record"],
            "compared_with_before": result,
            "sets": [{"kg": number(x["weight_kg"]), "reps": x["reps"]} for x in s["sets"]],
        }
        for s, result in newest_first
    ]
    assert answer["best"] == {"kg": 70.0}
    assert answer["personal_bests"] == in_app["records_count"]
    assert answer["rep_bests"] == [
        {"reps": b["reps"], "kg": number(b["kg"]), "date": b["day"]} for b in in_app["rep_bests"]
    ]
    goal = in_app["goal"]
    assert answer["next_plate"] == {
        "unit": units,
        "next": number(goal["next"]),
        "now": number(goal["now"]),
        "to_go": number(goal["to_go"]),
        "weeks_at_this_pace": in_app["pace_weeks"],
    }
    assert "held" not in answer


async def test_progress_of_a_one_sided_lift(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    for week, left, right in ((1, "20", "24"), (0, "22", "24")):
        at = MONDAY - timedelta(weeks=week)
        session = session_payload(plan, started_at=at)
        sets = [
            set_payload(session["id"], slug=ROW, kg=kg, side=side, started_at=at)
            for side, kg in (("left", left), ("right", right))
        ]
        await sync(ada, [session], sets)

    answer = await read(await connect(ada), "get_exercise_progress", slug=ROW)

    in_app = (await ada.get(f"/api/v1/progress/exercises/{ROW}")).json()
    assert answer["one_sided"] is True
    assert [
        (s["estimated_max_kg"], s["heaviest_kg"], s["personal_best"]) for s in answer["sessions"]
    ] == [
        (number(s["e1rm_kg"]), number(s["heaviest_kg"]), s["record"])
        for s in reversed(in_app["sessions"])
    ]
    assert answer["best"] == {"kg": number(in_app["best"]["kg"])} == {"kg": 22.0}
    # Done at the same moment here, so their order is chance.
    assert {s["side"] for s in answer["sessions"][0]["sets"]} == {"left", "right"}


async def test_a_slug_is_taken_as_it_is(ada: httpx2.AsyncClient, connect: Connect) -> None:
    """An import can bring one that looks like a lift of the library."""
    lookalike = f"{SQUAT}\n"
    session = session_payload(await followed(ada), started_at=MONDAY)
    sets = [
        set_payload(session["id"], slug=slug, kg=kg, index=n, started_at=MONDAY)
        for n, (slug, kg) in enumerate(((SQUAT, "60"), (lookalike, "90")))
    ]
    await sync(ada, [session], sets)
    agent = await connect(ada)

    answer = await read(agent, "get_exercise_progress", slug=lookalike)

    assert (answer["slug"], answer["best"]) == ({"user_text": lookalike}, {"kg": 90.0})
    assert "exercise_not_found: " in await refused(agent, "get_exercise", slug=lookalike)


async def test_progress_in_a_lighter_week(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada, started_on="2026-11-30", deload={"every_weeks": 2})
    await weekly(ada, plan, "60", "65")

    answer = await read(await connect(ada), "get_exercise_progress", slug=SQUAT)

    assert answer["held"] == "deload"
    assert "next_plate" not in answer


async def test_progress_of_a_lift_never_done(ada: httpx2.AsyncClient, connect: Connect) -> None:
    answer = await read(await connect(ada), "get_exercise_progress", slug=SQUAT)

    assert (answer["sessions"], answer["rep_bests"], answer["personal_bests"]) == ([], [], 0)
    assert "best" not in answer


async def test_progress_of_a_deleted_private_exercise(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    slug = await own_exercise(ada)
    plan = await followed(ada)
    session = session_payload(plan, started_at=MONDAY)
    await sync(ada, [session], [set_payload(session["id"], slug=slug, started_at=MONDAY)])
    await ada.delete(f"/api/v1/exercises/{slug}")

    answer = await read(await connect(ada), "get_exercise_progress", slug=slug)

    assert len(answer["sessions"]) == 1
    assert "name" not in answer


# --- Changes of a plan ----------------------------------------------------------------------


async def test_changes_newest_first_and_read_on(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    plan = await followed(ada)
    for reason in ("First", "Second", "Third"):
        await change_name(ada, plan, reason)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE plan_revisions SET actor_kind = 'agent', actor_label = 'Helper' "
                "WHERE number = 3"
            )
        )
    third = (await ada.get(f"/api/v1/plans/{plan['id']}/revisions")).json()[3]
    undone = await ada.post(
        f"/api/v1/plans/{plan['id']}/revisions/{third['id']}/undo", json={"mode": "only_this"}
    )
    assert undone.status_code == 200, undone.text
    agent = await connect(ada)

    page = await read(agent, "list_plan_changes", plan_id=plan["id"], limit=3)
    rest = await read(agent, "list_plan_changes", plan_id=plan["id"], limit=3, before=3)

    in_app = (await ada.get(f"/api/v1/plans/{plan['id']}/revisions")).json()
    changes = page["changes"] + rest["changes"]
    assert [(c["number"], c["revision_id"]) for c in changes] == [
        (r["number"], r["id"]) for r in reversed(in_app)
    ]
    assert [datetime.fromisoformat(c["at"]) for c in changes] == [
        datetime.fromisoformat(r["created_at"]) for r in reversed(in_app)
    ]
    undo, last, by_agent = page["changes"]
    assert undo["by"] == "person" and undo["undoes_revision_id"] == third["id"]
    assert last["reason"] == {"user_text": "Third"}
    assert (by_agent["by"], by_agent["agent"]) == ("agent", {"user_text": "Helper"})
    assert "agent" not in last
    assert "before" in page["cut"] and "cut" not in rest
    assert set(changes[-1]) == {"revision_id", "number", "at", "by"}  # it was made


# --- Whose data, and what is not there --------------------------------------------------------


async def test_what_is_missing_looks_like_what_is_not_theirs(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    """An unknown name, someone else's, and one that no database could hold."""
    others = await own_exercise(ben, name="Secret lift")
    agent = await connect(ada)

    for tool in ("get_exercise", "get_exercise_progress"):
        said = {
            await refused(agent, tool, slug=slug)
            for slug in (others, "no-such-lift", "x\x00y", "a b")
        }
        [message] = said
        assert "exercise_not_found: " in message and "search_exercises" in message
    assert (await read(agent, "search_exercises", q="Secret lift"))["exercises"] == []


async def test_a_plan_that_is_missing_archived_or_not_theirs(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    others, archived = await followed(ben), await followed(ada)
    await ada.delete(f"/api/v1/plans/{archived['id']}")
    agent = await connect(ada)

    said = {
        await refused(agent, tool, plan_id=plan_id, **more)
        for tool, more in (
            ("list_plan_changes", {}),
            ("get_plan", {}),
            ("get_plan", {"workout_id": "day-a"}),
        )
        for plan_id in (others["id"], archived["id"], str(uuid4()), "not-an-id", "\x00", "")
    }

    [message] = {error.partition(": ")[2] for error in said}  # what is before it names the tool
    assert "plan_not_found: " in message and "get_profile" in message
    assert "no_active_plan: " in await refused(agent, "get_plan")


async def test_a_workout_to_read_on_from_that_is_not_theirs(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    others = await log_session(ben, await followed(ben), MONDAY, [("60", 8)])
    agent = await connect(ada)

    said = {
        await refused(agent, "get_workout_history", before=session)
        for session in (others, str(uuid4()), "not-an-id")
    }

    [message] = said
    assert "workout_not_found: " in message


async def test_every_tool_shows_only_the_persons_own(
    ada: httpx2.AsyncClient, ben: httpx2.AsyncClient, connect: Connect
) -> None:
    """Both have the same kind of data. Nothing of Ben's is in any answer for Ada."""
    ids: dict[str, set[str]] = {}
    plans, own = {}, {}
    for name, person in (("ada", ada), ("ben", ben)):
        await person.post("/api/v1/me/consent/health")
        own[name] = await own_exercise(person, name=f"Lift of {name}", cues=[f"Cue of {name}"])
        plan = plans[name] = await followed(person, name=f"Plan of {name}")
        await change_name(person, plan, f"Reason of {name}")
        session = session_payload(plan, started_at=MONDAY)
        session["workout_name"] = f"Workout of {name}"
        sets = [
            set_payload(session["id"], slug=slug, index=n, started_at=MONDAY, note=f"Of {name}")
            for n, slug in enumerate((SQUAT, own[name]))
        ]
        await sync(person, [session], sets)
        revisions = (await person.get(f"/api/v1/plans/{plan['id']}/revisions")).json()
        ids[name] = {plan["id"], own[name], session["id"], *(r["id"] for r in revisions)}
    agent = await connect(ada)

    answers = [
        await read(agent, "get_profile"),
        await read(agent, "search_exercises", q="Lift of"),
        await read(agent, "get_exercise", slug=own["ada"]),
        await read(agent, "get_plan"),
        await read(agent, "get_plan", plan_id=plans["ada"]["id"]),
        await read(agent, "get_workout_history"),
        await read(agent, "get_exercise_progress", slug=SQUAT),
        await read(agent, "list_plan_changes", plan_id=plans["ada"]["id"]),
    ]

    for answer in answers:
        said = json.dumps(answer)
        assert any(i in said for i in ids["ada"]), said
        assert not any(i in said for i in ids["ben"]), said
        assert "of ben" not in said.lower()


# --- A person's words -----------------------------------------------------------------------


async def test_whatever_a_person_wrote_is_marked(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    """The same hidden order in every text there is. It arrives only as `user_text`."""
    order = ORDER
    slug = await own_exercise(
        ada,
        name=order,
        equipment=order,
        pattern=order,
        primary_muscles=[order],
        secondary_muscles=[order],
        aliases=[order],
        instructions=[order],
        cues=[order],
    )
    exercise = {
        "type": "exercise",
        "id": order.replace(" ", "_"),  # looks like an id, and is not one of the app's
        "exercise": order,
        "sets": [reps_set(f"{order} set", 6, 8, "60")],
        "tempo": order,
        "cues": order,
        "notes": order,
        "protects": [order],
    }
    member = {"target": {"kind": "reps", "min": 5, "max": 5}, "cues": order}
    group = {
        "type": "group",
        "id": f"{order} group",
        "kind": "superset",
        "rounds": 2,
        "rest_after_round_s": 60,
        "members": [
            {"id": f"{order} one", "exercise": slug, **member},
            {"id": f"{order} two", "exercise": order, **member},
        ],
    }
    workout = {
        "id": f"{order} day",
        "name": order,
        "notes": order,
        "sections": [{"id": f"{order} part", "name": order, "items": [exercise, group]}],
    }
    plan = await followed(
        ada,
        name=order,
        notes=order,
        substitutions=[{"avoid": order, "use": order, "reason": order}],
        workouts=[workout],
    )
    session = session_payload(plan, started_at=MONDAY)
    sets = [
        set_payload(session["id"], slug=s, item_id=order, index=n, started_at=MONDAY, note=order)
        for n, s in enumerate((slug, order))
    ]
    await sync(ada, [session], sets)
    await change_name(ada, plan, order)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE plan_revisions SET actor_kind = 'agent', actor_label = :order "
                "WHERE number = 2"
            ),
            {"order": order},
        )
    agent = await connect(ada)

    answers = {
        "get_profile": await read(agent, "get_profile"),
        "search_exercises": await read(agent, "search_exercises", q=order),
        "get_exercise": await read(agent, "get_exercise", slug=slug),
        "get_plan": await read(agent, "get_plan"),
        "get_workout_history": await read(agent, "get_workout_history"),
        "own progress": await read(agent, "get_exercise_progress", slug=slug),
        "unknown progress": await read(agent, "get_exercise_progress", slug=order),
        "list_plan_changes": await read(agent, "list_plan_changes", plan_id=plan["id"]),
    }

    for name, answer in answers.items():
        said = [marked for value, marked in strings(answer) if order in value.replace("_", " ")]
        assert said and all(said), (name, answer)
    assert plain(answers["get_plan"]["document"])["workouts"][0]["sections"]


# --- Pain -----------------------------------------------------------------------------------


async def test_pain_only_with_consent(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    """Asked at every call. Without consent the answers are those of someone who never logged
    any pain: also what the app works out from it is not there."""
    await ada.post("/api/v1/me/consent/health")
    plan = await followed(ada)
    for week, pain in ((1, None), (0, 6)):
        at = MONDAY - timedelta(weeks=week)
        session = session_payload(plan, started_at=at)
        await sync(ada, [session], [set_payload(session["id"], kg="70", started_at=at, pain=pain)])
    agent = await connect(ada)

    async def answers() -> list[dict[str, Any]]:
        return [
            await read(agent, "get_profile"),
            await read(agent, "get_workout_history"),
            await read(agent, "get_exercise_progress", slug=SQUAT),
            await read(agent, "get_plan"),
        ]

    async def as_owner(statement: str) -> None:
        async with owner_engine.begin() as conn:
            await conn.execute(text(statement))

    profile, workouts, progress, _ = await answers()
    assert profile["may_read_pain"] is True
    assert workouts["workouts"][0]["exercises"][0]["sets"] == [{"kg": 70.0, "reps": 8, "pain": 6}]
    assert progress["sessions"][0]["sets"] == [{"kg": 70.0, "reps": 8, "pain": 6}]
    assert progress["held"] == "pain"

    # Withdrawing deletes the scores too. Here they are left behind, to test this check alone.
    await as_owner("UPDATE users SET health_consent_at = NULL")
    without_consent = await answers()
    await as_owner("UPDATE performed_sets SET pain = NULL")
    never_logged = await answers()

    assert without_consent == never_logged
    assert without_consent[0]["may_read_pain"] is False
    assert "next_plate" in without_consent[2]


# --- Arguments ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("search_exercises", {"limit": 26}),
        ("search_exercises", {"limit": 0}),
        ("search_exercises", {"q": "x" * 201}),
        ("get_exercise", {"slug": "x" * 201}),
        ("get_exercise", {}),
        ("get_workout_history", {"limit": 21}),
        ("get_workout_history", {"since": "yesterday"}),
        ("get_exercise_progress", {"slug": SQUAT, "weeks": 53}),
        ("get_exercise_progress", {"slug": SQUAT, "weeks": 0}),
        ("list_plan_changes", {"plan_id": "x", "limit": 21}),
        ("list_plan_changes", {"plan_id": "x", "before": 0}),
    ],
)
async def test_arguments_have_bounds(
    ada: httpx2.AsyncClient, connect: Connect, tool: str, arguments: dict[str, Any]
) -> None:
    assert "validation error" in await refused(await connect(ada), tool, **arguments)


async def test_odd_words_to_search_for(ada: httpx2.AsyncClient, connect: Connect) -> None:
    agent = await connect(ada)

    assert (await read(agent, "search_exercises", q="squat\x00"))["exercises"]
    everything = await read(agent, "search_exercises")
    assert await read(agent, "search_exercises", q=" ") == everything
    assert await read(agent, "search_exercises", q="\x00") == everything
    two_words = await read(agent, "search_exercises", q="bench press")
    assert await read(agent, "search_exercises", q="bench\tpress") == two_words
    assert await read(agent, "search_exercises", q="bench\x00press") == two_words
    assert (await read(agent, "search_exercises", q="%' & | !"))["exercises"] == []


async def test_nothing_of_a_call_is_logged(
    ada: httpx2.AsyncClient, connect: Connect, caplog: pytest.LogCaptureFixture
) -> None:
    await log_session(ada, await followed(ada), MONDAY, [("60", 8)])
    agent = await connect(ada)
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    await read(agent, "search_exercises", q="secret words")
    await refused(agent, "get_exercise", slug="secret words")
    await refused(agent, "list_plan_changes", plan_id="secret words")
    await read(agent, "get_workout_history")

    ours = [r for r in caplog.records if not r.name.startswith(("httpx2", "httpcore2", "asyncio"))]
    said = "\n".join(caplog.handler.format(record) for record in ours)
    assert "exercise_not_found in tool get_exercise" in said
    assert "secret words" not in said and "Day A" not in said


# --- Size and speed -------------------------------------------------------------------------


async def wire(agent: Caller, tool: str, **arguments: Any) -> dict[str, Any]:
    """The answer, once it is known to be small enough as it goes over the wire."""
    response = await agent.send("tools/call", {"name": tool, "arguments": arguments})
    assert len(response.content) < MOST_BYTES, (tool, len(response.content))
    result = response.json()["result"]
    assert not result.get("isError"), result
    answer: dict[str, Any] = result["structuredContent"]
    return answer


async def test_a_lift_done_every_day_with_long_notes(
    ada: httpx2.AsyncClient, connect: Connect, owner_engine: AsyncEngine
) -> None:
    await history(owner_engine, await user_id(ada), 260, [SQUAT])  # 24 sets each time

    answer = await wire(await connect(ada), "get_exercise_progress", slug=SQUAT, weeks=52)

    assert "get_workout_history" in answer["cut"]
    assert answer["sessions"][0]["date"] == "2026-12-04"
    assert len(answer["sessions"]) > 10


async def test_private_exercises_with_the_longest_texts(
    ada: httpx2.AsyncClient, connect: Connect
) -> None:
    long = "😀" * 200
    lists = ("aliases", "instructions", "cues")
    slugs = [
        await own_exercise(
            ada, name=f"Odd {n}", equipment="other", **{name: [long] * 30 for name in lists}
        )
        for n in range(3)
    ]
    agent = await connect(ada)

    found = await wire(agent, "search_exercises", q="Odd", limit=25)
    alone = await wire(agent, "search_exercises", q="Odd 0", limit=1)
    one = await wire(agent, "get_exercise", slug=slugs[0])

    assert found["exercises"]
    assert "narrow" in found["cut"].lower()
    assert "shortened" in alone["cut"]
    assert "shortened" in one["cut"]
    assert one["cues"] == [{"user_text": "😀" * 30 + "…"}] * 30


async def test_the_longest_reasons(ada: httpx2.AsyncClient, connect: Connect) -> None:
    plan = await followed(ada)
    for _ in range(20):
        await change_name(ada, plan, "😀" * 500)
    agent = await connect(ada)

    seen, before = [], None
    while True:
        page = await wire(agent, "list_plan_changes", plan_id=plan["id"], limit=20, before=before)
        seen += [change["number"] for change in page["changes"]]
        if "cut" not in page:
            break
        before = seen[-1]

    assert seen == list(range(21, 0, -1))


async def test_five_years_are_small_and_quick(
    owner_engine: AsyncEngine, signed_in_client: SignedInClient, connect: Connect
) -> None:
    """And they take as many queries as a month does."""
    slugs = (await library(owner_engine))[:30]
    counts: list[dict[str, int]] = []
    for weeks in (4, 260):
        http = await signed_in_client(f"weeks-{weeks}@example.org")
        plan = await create_plan(http, json.loads(REFERENCE.read_text("utf-8")))
        await activate(http, plan["id"])
        for n in range(2 if weeks == 4 else 40):
            await change_name(http, plan, f"{n} " + "ж" * 490)
        await history(owner_engine, await user_id(http), weeks, slugs)
        async with owner_engine.begin() as conn:
            await conn.execute(text("UPDATE performed_sets SET note = repeat('ж', 60)"))
        agent = await connect(http)
        calls: dict[str, dict[str, Any]] = {
            "get_profile": {},
            "get_coaching_guide": {},
            "search_exercises": {"limit": 25},
            "get_exercise": {"slug": SQUAT},
            "get_plan": {},
            "get_workout_history": {"limit": 20},
            "get_exercise_progress": {"slug": SQUAT, "weeks": 52},
            "list_plan_changes": {"plan_id": plan["id"], "limit": 20},
        }
        counts.append({})
        for tool, arguments in calls.items():
            with counted_queries() as statements:
                start = perf_counter()
                await wire(agent, tool, **arguments)
                took = perf_counter() - start
            counts[-1][tool] = len(statements)
            assert took < MOST_SECONDS, (tool, took)
            print(weeks, tool, len(statements), round(took, 3))

    assert counts[0] == counts[1]
