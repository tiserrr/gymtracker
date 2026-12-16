"""Progress: the per-exercise series with records, and the weekly overview (spec §9.7)."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx2
import pytest

from conftest import FakeClock, SignedInClient
from gymtracker.training.e1rm import epley
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    create_plan,
    log_session,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

PUSHUPS = "pushups"  # measured in reps
SIDE_PLANK = "side-plank"  # measured in time

pytestmark = pytest.mark.usefixtures("seeded_library")


def progress_url(slug: str) -> str:
    return f"/api/v1/progress/exercises/{slug}"


async def progress(http: httpx2.AsyncClient, slug: str, **params: str) -> dict[str, Any]:
    response = await http.get(progress_url(slug), params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def train(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    started_at: datetime,
    slug: str,
    sets: list[dict[str, Any]],
    *,
    status: str = "finished",
) -> str:
    """Sync one session in which `slug` was done with these sets (each is set_payload kwargs)."""
    session = session_payload(plan, started_at=started_at, status=status)
    payloads = [
        set_payload(
            session["id"],
            slug=slug,
            index=n,
            started_at=started_at + timedelta(minutes=5 + 3 * n),
            **kwargs,
        )
        for n, kwargs in enumerate(sets)
    ]
    result = await sync(http, [session], payloads)
    assert result["rejected"] == [], result
    return str(session["id"])


async def test_points_use_working_sets_only(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(
        http,
        plan,
        MONDAY,
        SQUAT,
        [
            {"kg": "100", "reps": 1, "kind": "warmup"},  # warm-ups never count
            {"kg": "60", "reps": 8},
            {"kg": "60", "reps": 6, "pain": None},
            {"kg": "90", "reps": 5, "deleted": True},  # removed on the phone
        ],
    )
    # A session still going on, and one that was abandoned, are not history yet.
    await train(
        http, plan, MONDAY + timedelta(days=1), SQUAT, [{"kg": "200", "reps": 1}], status="active"
    )
    await train(
        http,
        plan,
        MONDAY + timedelta(days=2),
        SQUAT,
        [{"kg": "200", "reps": 1}],
        status="abandoned",
    )

    body = await progress(http, SQUAT)

    [point] = body["points"]
    assert body["measure"] == "weight_reps"
    assert body["unilateral"] is False
    assert Decimal(point["heaviest_kg"]) == Decimal("60")
    assert Decimal(point["e1rm_kg"]) == epley(Decimal(60), 8)
    assert Decimal(point["volume_kg"]) == Decimal(60 * 8 + 60 * 6)
    assert point["best_reps"] == 8
    assert point["side"] is None
    assert point["date"] == "2026-12-07"
    [session] = body["sessions"]
    assert session["date"] == "2026-12-07"
    assert [(Decimal(s["weight_kg"]), s["reps"]) for s in session["sets"]] == [
        (Decimal(60), 8),
        (Decimal(60), 6),
    ]


async def test_records_flags(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])  # volume 1440
    await log_session(http, plan, MONDAY + timedelta(days=2), [("62.5", 8), ("62.5", 7)])
    await log_session(http, plan, MONDAY + timedelta(days=4), [("60", 5)])

    body = await progress(http, SQUAT)

    first, second, third = body["points"]
    assert first["records"] == []  # nothing to beat yet
    assert second["records"] == ["heaviest", "e1rm"]  # more weight, but less total than day one
    assert third["records"] == []
    assert Decimal(body["records"]["heaviest"]["value"]) == Decimal("62.5")
    assert body["records"]["heaviest"]["date"] == "2026-12-09"
    assert Decimal(body["records"]["e1rm"]["value"]) == epley(Decimal("62.5"), 8)
    assert Decimal(body["records"]["volume"]["value"]) == Decimal(1440)
    assert body["records"]["volume"]["date"] == "2026-12-07"


async def test_from_and_to_limit_the_points(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for days in (0, 2, 4):
        await log_session(http, plan, MONDAY + timedelta(days=days), [("60", 8)])

    body = await progress(http, SQUAT, **{"from": "2026-12-09", "to": "2026-12-09"})

    assert [p["date"] for p in body["points"]] == ["2026-12-09"]


async def test_unilateral_split_by_side(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(
        http,
        plan,
        MONDAY,
        ROW,
        [
            {"kg": "20", "reps": 10, "side": "left"},
            {"kg": "20", "reps": 10, "side": "right"},
            {"kg": "22", "reps": 8, "side": "right"},
        ],
    )

    body = await progress(http, ROW)

    assert body["unilateral"] is True
    by_side = {p["side"]: p for p in body["points"]}
    assert set(by_side) == {"left", "right"}
    assert Decimal(by_side["left"]["heaviest_kg"]) == Decimal(20)
    assert Decimal(by_side["right"]["heaviest_kg"]) == Decimal(22)
    assert Decimal(by_side["right"]["volume_kg"]) == Decimal(20 * 10 + 22 * 8)
    assert by_side["left"]["session_id"] == by_side["right"]["session_id"]


async def test_bodyweight_exercise_has_reps_not_kg(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(
        http,
        plan,
        MONDAY,
        PUSHUPS,
        [{"kg": None, "reps": 12}, {"kg": "0", "reps": 15}],  # weight 0 is no weight
    )

    body = await progress(http, PUSHUPS)

    [point] = body["points"]
    assert body["measure"] == "reps"
    assert point["heaviest_kg"] is None
    assert point["e1rm_kg"] is None
    assert point["volume_kg"] is None
    assert point["best_reps"] == 15
    assert body["records"] == {"heaviest": None, "e1rm": None, "volume": None}


async def test_time_exercise_has_best_time(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(
        http,
        plan,
        MONDAY,
        SIDE_PLANK,
        [
            {"kg": None, "reps": None, "duration_s": 30, "side": "left"},
            {"kg": None, "reps": None, "duration_s": 45, "side": "left"},
        ],
    )

    body = await progress(http, SIDE_PLANK)

    [point] = body["points"]
    assert body["measure"] == "time"
    assert point["best_time_s"] == 45
    assert point["best_reps"] is None
    assert point["heaviest_kg"] is None


async def test_pain_is_the_worst_of_the_session(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY, SQUAT, [{"reps": 8, "pain": 2}, {"reps": 8, "pain": 5}])

    [point] = (await progress(http, SQUAT))["points"]

    assert point["max_pain"] == 5


async def test_no_history_returns_empty_points(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    body = await progress(http, SQUAT)  # in the library, never trained

    assert body["points"] == []
    assert body["sessions"] == []
    assert body["records"] == {"heaviest": None, "e1rm": None, "volume": None}


async def test_unknown_exercise_is_not_found(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(progress_url("no-such-exercise"))

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "exercise_not_found"


async def test_history_stays_after_the_exercise_leaves_the_plan(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8)])
    removed = await http.patch(
        f"/api/v1/plans/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": [{"op": "delete", "id": "a-squat"}]},
    )
    assert removed.status_code == 200, removed.text

    body = await progress(http, SQUAT)

    assert [Decimal(p["heaviest_kg"]) for p in body["points"]] == [Decimal(60)]


async def test_records_are_all_time_even_when_a_range_is_asked(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8)])
    await log_session(http, plan, MONDAY + timedelta(days=2), [("62.5", 8)])
    await log_session(http, plan, MONDAY + timedelta(days=4), [("60", 5)])

    only_last = await progress(http, SQUAT, **{"from": "2026-12-11"})
    only_second = await progress(http, SQUAT, **{"from": "2026-12-09", "to": "2026-12-09"})

    assert [p["records"] for p in only_last["points"]] == [[]]  # not the first point of the range
    assert [p["records"] for p in only_second["points"]] == [["heaviest", "e1rm", "volume"]]
    assert only_last["records"]["heaviest"]["date"] == "2026-12-09"  # best ever, outside the range


async def test_unilateral_records_are_flagged_per_side(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(
        http,
        plan,
        MONDAY,
        ROW,
        [{"kg": "20", "reps": 8, "side": "left"}, {"kg": "25", "reps": 8, "side": "right"}],
    )
    await train(
        http,
        plan,
        MONDAY + timedelta(days=2),
        ROW,
        [{"kg": "22", "reps": 8, "side": "left"}, {"kg": "25", "reps": 8, "side": "right"}],
    )

    body = await progress(http, ROW)

    flags = {(p["date"], p["side"]): p["records"] for p in body["points"]}
    # 22 kg is below the right side's 25 kg, yet it is the left side's best so far.
    assert flags[("2026-12-09", "left")] == ["heaviest", "e1rm", "volume"]
    assert flags[("2026-12-09", "right")] == []
    assert flags[("2026-12-07", "left")] == []
    # The summary is the overall best of both sides.
    assert Decimal(body["records"]["heaviest"]["value"]) == Decimal(25)
    assert body["records"]["heaviest"]["date"] == "2026-12-07"


async def test_dates_and_range_follow_the_user_timezone(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    current = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**current, "timezone": "Europe/Helsinki"})
    # Sunday 23:30 UTC is Monday 01:30 in Helsinki.
    await log_session(http, plan, datetime(2026, 12, 6, 23, 30, tzinfo=UTC), [("60", 8)])

    on_monday = await progress(http, SQUAT, **{"from": "2026-12-07", "to": "2026-12-07"})
    on_sunday = await progress(http, SQUAT, **{"from": "2026-12-06", "to": "2026-12-06"})

    assert [p["date"] for p in on_monday["points"]] == ["2026-12-07"]
    assert [s["date"] for s in on_monday["sessions"]] == ["2026-12-07"]
    assert on_sunday["points"] == []


CUSTOM = {
    "name": "Sled Drag",
    "equipment": "other",
    "body_region": "lower",
    "measure": "weight_reps",
    "primary_muscles": ["quadriceps"],
}


async def test_history_stays_after_a_custom_exercise_is_deleted(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    plan = await create_plan(ada, plan_document())
    slug = (await ada.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    await train(ada, plan, MONDAY, slug, [{"kg": "40", "reps": 10}])
    assert (await bob.get(progress_url(slug))).status_code == 404  # someone else's exercise
    assert (await ada.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    body = await progress(ada, slug)

    assert body["measure"] == "weight_reps"  # inferred from the sets
    assert body["unilateral"] is False
    assert [Decimal(p["heaviest_kg"]) for p in body["points"]] == [Decimal(40)]
    assert (await bob.get(progress_url(slug))).status_code == 404


# --- Trained exercises (the Progress screen's list) ----------------------------------------

TRAINED_URL = "/api/v1/progress/exercises"


async def test_trained_exercises_newest_first_with_latest_point(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await train(http, plan, MONDAY, SQUAT, [{"kg": "60", "reps": 8}])
    await train(http, plan, MONDAY + timedelta(days=2), SQUAT, [{"kg": "62.5", "reps": 8}])
    await train(http, plan, MONDAY + timedelta(days=1), PUSHUPS, [{"kg": "0", "reps": 15}])
    # Unfinished sessions and other exercises never trained are not listed.
    await train(
        http,
        plan,
        MONDAY,
        SIDE_PLANK,
        [{"kg": None, "reps": None, "duration_s": 40}],
        status="active",
    )

    response = await http.get(TRAINED_URL)

    assert response.status_code == 200, response.text
    body = response.json()
    assert [e["slug"] for e in body] == [SQUAT, PUSHUPS]
    squat, pushups = body
    assert squat["name"] == "Barbell Squat"
    assert squat["measure"] == "weight_reps"
    assert Decimal(squat["latest"]["heaviest_kg"]) == Decimal("62.5")
    assert pushups["measure"] == "reps"
    assert pushups["latest"]["heaviest_kg"] is None  # bodyweight: no kilograms
    assert pushups["latest"]["best_reps"] == 15


async def test_trained_exercises_keep_a_deleted_custom_exercise(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    plan = await create_plan(ada, plan_document())
    slug = (await ada.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    await train(ada, plan, MONDAY, slug, [{"kg": "40", "reps": 10}])
    assert (await ada.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    [entry] = (await ada.get(TRAINED_URL)).json()

    assert entry["slug"] == slug
    assert entry["name"] is None  # the library row is gone; the history stays
    assert (await bob.get(TRAINED_URL)).json() == []  # never someone else's


# --- Overview -----------------------------------------------------------------------------


async def overview(http: httpx2.AsyncClient, **params: Any) -> dict[str, Any]:
    response = await http.get("/api/v1/progress/overview", params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def test_overview_done_vs_planned(signed_in_client: SignedInClient, clock: FakeClock) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())  # Monday, Wednesday, Friday
    await activate(http, plan["id"])
    clock.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)  # Thursday
    last_week = MONDAY - timedelta(days=6)
    first = await log_session(http, plan, last_week, [("60", 8)])
    second = await log_session(http, plan, MONDAY, [("60", 8)])
    third = await log_session(http, plan, MONDAY + timedelta(days=2), [("60", 8)])
    await log_session(http, plan, MONDAY + timedelta(days=1), [("60", 8)], status="active")

    body = await overview(http, weeks=3)

    assert body["weeks"] == [
        # Nothing for 2026-11-23: the weeks start with the first finished workout's week.
        {"week_start": "2026-11-30", "done": 1, "planned": 3},
        {"week_start": "2026-12-07", "done": 2, "planned": 3},
    ]
    assert [s["id"] for s in body["recent_sessions"]] == [third, second, first]  # newest first
    newest = body["recent_sessions"][0]
    assert newest["date"] == "2026-12-09"
    assert newest["workout_name"] == "Day A"
    assert newest["duration_s"] == 3600


async def test_overview_without_active_plan_plans_nothing(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    body = await overview(http, weeks=2)

    assert [w["planned"] for w in body["weeks"]] == [0]
    assert body["recent_sessions"] == []


async def test_overview_shows_no_weeks_before_the_first_workout(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    clock.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)

    async def week_starts() -> list[str]:
        return [w["week_start"] for w in (await overview(http, weeks=3))["weeks"]]

    assert await week_starts() == ["2026-12-07"]  # a new account: only this week
    # A week without a workout after the first one still counts.
    test_workout = await log_session(http, plan, MONDAY - timedelta(weeks=2), [("60", 8)])
    assert await week_starts() == ["2026-11-23", "2026-11-30", "2026-12-07"]
    # An older first workout does not widen the window that was asked for.
    await log_session(http, plan, MONDAY - timedelta(weeks=6), [("60", 8)])
    assert await week_starts() == ["2026-11-23", "2026-11-30", "2026-12-07"]

    assert (await http.delete(f"/api/v1/sessions/{test_workout}")).status_code == 204
    body = await overview(http, weeks=3)
    assert [w["done"] for w in body["weeks"]] == [0, 0, 0]


async def test_deleted_workout_leaves_progress(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    clock.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    session = await log_session(http, plan, MONDAY, [("60", 8)])
    assert len((await progress(http, SQUAT))["points"]) == 1

    assert (await http.delete(f"/api/v1/sessions/{session}")).status_code == 204

    assert (await progress(http, SQUAT))["points"] == []
    assert (await http.get(TRAINED_URL)).json() == []
    body = await overview(http, weeks=2)
    assert [w["done"] for w in body["weeks"]] == [0]
    assert body["recent_sessions"] == []


async def test_overview_rotation_plans_every_workout(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    document = plan_document(schedule="rotation")
    for workout in document["workouts"]:
        workout["weekday"] = None
    plan = await create_plan(http, document)
    await activate(http, plan["id"])

    body = await overview(http, weeks=1)

    assert body["weeks"][0]["planned"] == 3


async def test_overview_weeks_follow_the_user_timezone(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    clock.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    # Sunday 23:30 UTC is already Monday 01:30 in Helsinki: next week's first workout.
    await log_session(http, plan, datetime(2026, 12, 6, 23, 30, tzinfo=UTC), [("60", 8)])

    utc_weeks = (await overview(http, weeks=2))["weeks"]
    current = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**current, "timezone": "Europe/Helsinki"})
    helsinki = await overview(http, weeks=2)

    assert [w["done"] for w in utc_weeks] == [1, 0]
    assert [(w["week_start"], w["done"]) for w in helsinki["weeks"]] == [("2026-12-07", 1)]
    assert helsinki["recent_sessions"][0]["date"] == "2026-12-07"


async def test_overview_rejects_silly_week_counts(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    assert (await http.get("/api/v1/progress/overview", params={"weeks": 0})).status_code == 422
    assert (await http.get("/api/v1/progress/overview", params={"weeks": 53})).status_code == 422


async def test_other_users_sessions_never_counted(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    plan = await create_plan(bob, plan_document())
    await activate(bob, plan["id"])
    await log_session(bob, plan, MONDAY, [("100", 5)])

    ada_exercise = await progress(ada, SQUAT)
    ada_overview = await overview(ada, weeks=2)

    assert ada_exercise["points"] == []
    assert ada_exercise["records"]["heaviest"] is None
    assert [(w["done"], w["planned"]) for w in ada_overview["weeks"]] == [(0, 0)]
    assert ada_overview["recent_sessions"] == []
