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


# --- Strength and what it adds to an exercise ---------------------------------------------

STRENGTH_URL = "/api/v1/progress/strength"
NEW_NOTHING: dict[str, Any] = {
    "rep_bests": [],
    "goal": None,
    "pace_weeks": None,
    "results": [],
    "records_count": 0,
}


def new_fields(body: dict[str, Any]) -> dict[str, Any]:
    return {key: body[key] for key in NEW_NOTHING}


async def weekly_squats(http: httpx2.AsyncClient, *weights: str) -> None:
    """One single a week, the last one in the week of MONDAY."""
    plan = await create_plan(http, plan_document())
    for weeks, kg in enumerate(reversed(weights)):
        await log_session(http, plan, MONDAY - timedelta(weeks=weeks), [(kg, 1)])


@pytest.fixture
def thursday(clock: FakeClock) -> None:
    clock.current = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("period", "sessions"), [("4w", 4), ("12w", 12), ("1y", 52), ("all", 60), (None, 12)]
)
async def test_strength_covers_the_asked_period(
    signed_in_client: SignedInClient, thursday: None, period: str | None, sessions: int
) -> None:
    http = await signed_in_client("ada@example.org")
    await weekly_squats(http, *["60"] * 60)

    response = await http.get(STRENGTH_URL, params={"period": period} if period else {})

    assert response.status_code == 200, response.text
    body = response.json()
    [squat] = body["first_latest"]
    assert (squat["slug"], squat["name"], squat["sessions"]) == (SQUAT, "Barbell Squat", sessions)
    assert body["summary_lift"] == SQUAT
    assert body["line"]["lifts"] == [SQUAT]
    assert [row["slug"] for row in body["lifts"]] == [SQUAT]


async def test_strength_refuses_other_periods_and_strangers(
    signed_in_client: SignedInClient, api: httpx2.AsyncClient
) -> None:
    assert (await api.get(STRENGTH_URL)).status_code == 401
    http = await signed_in_client("ada@example.org")

    response = await http.get(STRENGTH_URL, params={"period": "2w"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_strength_of_an_empty_account(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(STRENGTH_URL)

    assert response.json() == {
        "line": {"percent": None, "lifts": [], "points": [], "sessions_missing": 6},
        "improved": [],
        "first_latest": [],
        "lifts": [],
        "summary_lift": None,
    }


async def test_an_exercise_has_its_goal_pace_rep_bests_and_results(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    http = await signed_in_client("ada@example.org")
    # 70 is the start; the best is 77.5 and the next barbell plate 80, 2.5 a week away.
    await weekly_squats(http, "70", "72.5", "75", "77.5")

    body = await progress(http, SQUAT)

    assert body["goal"]["slug"] == SQUAT
    assert body["goal"]["name"] == "Barbell Squat"
    assert Decimal(body["goal"]["next"]) == 80
    assert Decimal(body["goal"]["to_go"]) == Decimal("2.5")
    assert body["pace_weeks"] == 1
    assert body["results"] == ["first", "better", "better", "better"]
    assert body["records_count"] == 3  # the first session sets none
    [best] = body["rep_bests"]
    assert (best["reps"], Decimal(best["kg"]), best["day"]) == (1, Decimal("77.5"), "2026-12-07")


@pytest.mark.parametrize(
    "params",
    [
        {"period": "4w"},
        {"from": "2026-11-23", "to": "2026-11-30"},
        {"from": "2026-11-30"},
        {"to": "2026-11-23"},
    ],
)
async def test_the_new_fields_follow_the_days_asked_but_goal_and_pace_do_not(
    signed_in_client: SignedInClient, thursday: None, params: dict[str, str]
) -> None:
    http = await signed_in_client("ada@example.org")
    # Weeks of 2, 9, 16, 23, 30 November and 7 December.
    await weekly_squats(http, "65", "67.5", "70", "72.5", "75", "77.5")
    days = {
        "4w": ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"],
        "2026-11-23": ["2026-11-23", "2026-11-30"],
        "2026-11-30": ["2026-11-30", "2026-12-07"],
        None: ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"],
    }[params.get("period") or params.get("from")]

    body = await progress(http, SQUAT, **params)

    assert [s["date"] for s in body["sessions"]] == days
    assert body["results"] == ["better" if day != "2026-11-02" else "first" for day in days]
    assert body["records_count"] == len([day for day in days if day != "2026-11-02"])
    assert [r["day"] for r in body["rep_bests"]] == [days[-1]]
    assert Decimal(body["goal"]["next"]) == 80
    assert body["pace_weeks"] == 1


async def test_a_period_cuts_the_points_and_all_cuts_nothing(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    http = await signed_in_client("ada@example.org")
    await weekly_squats(http, "60", "62.5", "65", "67.5", "70")

    four = await progress(http, SQUAT, period="4w")
    everything = await progress(http, SQUAT, period="all")

    assert four["points"][0]["date"] == "2026-11-16"
    assert everything == await progress(http, SQUAT)


@pytest.mark.parametrize("extra", [{"from": "2026-12-01"}, {"to": "2026-12-01"}])
async def test_a_period_and_days_together_are_refused(
    signed_in_client: SignedInClient, extra: dict[str, str]
) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(progress_url(SQUAT), params={"period": "4w", **extra})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_an_exercise_with_no_set_that_counts_has_nothing_new(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    slug = (await http.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    await train(http, plan, MONDAY, slug, [{"kg": "40", "kind": "warmup"}])
    await train(http, plan, MONDAY, ROW, [{"kg": "40"}], status="active")

    assert new_fields(await progress(http, SQUAT)) == NEW_NOTHING  # never trained
    assert new_fields(await progress(http, ROW)) == NEW_NOTHING
    assert new_fields(await progress(http, slug)) == NEW_NOTHING
    assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 204
    assert new_fields(await progress(http, slug)) == NEW_NOTHING
    assert (await http.get(STRENGTH_URL)).json()["lifts"] == []


async def test_a_deleted_exercise_keeps_its_new_fields(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    slug = (await http.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    await train(http, plan, MONDAY, slug, [{"kg": "40", "reps": 10}])
    assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    body = await progress(http, slug)

    assert body["goal"]["name"] is None
    assert Decimal(body["goal"]["next"]) == 50  # no row: the plates of "other", every 10
    assert body["results"] == ["first"]
    assert [(r["reps"], r["day"]) for r in body["rep_bests"]] == [(10, "2026-12-07")]


async def test_goal_and_pace_are_in_pounds_for_a_pound_user(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    http = await signed_in_client("ada@example.org")
    settings = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**settings, "units": "lb"})
    # 135, 140, 145 and 150 lb, a week apart, as the phone sends them in kg.
    await weekly_squats(http, "61.235", "63.503", "65.771", "68.039")

    body = await progress(http, SQUAT)

    board = (await http.get("/api/v1/progress/board")).json()
    assert [body["goal"]] == board["nearly"]  # no workout chosen: the squat is nearly yours
    assert Decimal(body["goal"]["next"]) == 160  # pound plates go by 20
    assert Decimal(body["goal"]["to_go"]) == 10
    # 10 lb at 5 lb a week. In kg it would be 1.96 kg to the 70 at 2.27 kg a week: one week.
    assert body["pace_weeks"] == 2


# --- Wall ---------------------------------------------------------------------------------

WALL_URL = "/api/v1/progress/wall"


@pytest.mark.parametrize(
    ("period", "sessions"), [("4w", 4), ("12w", 12), ("1y", 52), ("all", 60), (None, 12)]
)
async def test_the_wall_covers_the_asked_period(
    signed_in_client: SignedInClient, thursday: None, period: str | None, sessions: int
) -> None:
    http = await signed_in_client("ada@example.org")
    await weekly_squats(http, *["60"] * 60)
    params = {"slug": SQUAT} | ({"period": period} if period else {})

    response = await http.get(WALL_URL, params=params)

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["sets"], body["lift_sets"]) == (sessions, sessions)
    assert Decimal(body["volume_kg"]) == 60 * sessions
    assert [stack["lifts"] for stack in body["stacks"]] == [[SQUAT]] * sessions
    assert [Decimal(week["volume_kg"]) for week in body["weeks"]] == [60] * sessions
    assert body["balance"] == {"push": sessions, "pull": 0, "front": sessions, "back": 0}


async def test_the_wall_draws_todays_blocks(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY - timedelta(days=7), [("60", 5)])
    await log_session(http, plan, MONDAY, [("60", 5), ("65", 5)])

    stacks = (await http.get(WALL_URL)).json()["stacks"]
    today = (await http.get("/api/v1/progress/board")).json()["stacks"]

    assert [stack["blocks"] for stack in stacks] == [[False], [False, True]]
    assert [{k: v for k, v in stack.items() if k != "lifts"} for stack in stacks] == today


async def test_the_wall_refuses_other_periods_and_strangers(
    signed_in_client: SignedInClient, api: httpx2.AsyncClient
) -> None:
    assert (await api.get(WALL_URL)).status_code == 401
    http = await signed_in_client("ada@example.org")

    response = await http.get(WALL_URL, params={"period": "2w"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_the_wall_of_an_empty_account(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(WALL_URL)

    assert response.json() == {
        "sets": 0,
        "volume_kg": "0",
        "stacks": [],
        "weeks": [],
        "muscles": [],
        "balance": {"push": 0, "pull": 0, "front": 0, "back": 0},
        "lift_sets": None,
    }


async def test_the_wall_knows_which_lifts_exist(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    unknown = await http.get(WALL_URL, params={"slug": "no_such_lift"})
    never_done = await http.get(WALL_URL, params={"slug": SQUAT})

    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "exercise_not_found"
    assert (never_done.status_code, never_done.json()["lift_sets"]) == (200, 0)


async def test_the_wall_keeps_a_deleted_custom_exercise(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    custom = {
        "name": "Sled Drag",
        "equipment": "machine",
        "body_region": "lower",
        "measure": "weight_reps",
        "primary_muscles": ["quadriceps"],
    }
    slug = (await http.post("/api/v1/exercises", json=custom)).json()["slug"]
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    await sync(http, [session], [set_payload(session["id"], slug=slug, started_at=MONDAY)])
    assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    response = await http.get(WALL_URL, params={"slug": slug})

    assert response.status_code == 200, response.text
    assert (response.json()["lift_sets"], response.json()["muscles"]) == (1, [])


# --- Plates -------------------------------------------------------------------------------

PLATES_URL = "/api/v1/progress/plates"


async def plates(http: httpx2.AsyncClient, **params: str) -> dict[str, Any]:
    response = await http.get(PLATES_URL, params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


@pytest.mark.parametrize(
    ("period", "points", "months", "won"),
    [
        # Sixty weekly workouts up to 7 December: the plates for 1, 5, 10, 25 and 50 of them
        # fell on 20 October and 17 November 2025, 22 December 2025, 6 April and 28 September.
        ("4w", 4, 0, 0),
        ("12w", 12, 1, 1),
        ("1y", 52, 10, 3),  # December 2025 to September 2026
        ("all", 60, 12, 5),  # October 2025 to September 2026
        (None, 12, 1, 1),
    ],
)
async def test_plates_covers_the_asked_period(
    signed_in_client: SignedInClient,
    thursday: None,
    period: str | None,
    points: int,
    months: int,
    won: int,
) -> None:
    http = await signed_in_client("ada@example.org")
    await weekly_squats(http, *["60"] * 60)

    body = await plates(http, **({"period": period} if period else {}))

    assert (body["road"]["slug"], body["road"]["last"]) == (SQUAT, None)
    assert Decimal(body["road"]["goal"]["next"]) == 70
    assert [Decimal(value) for value in body["ladder"]] == [70]
    assert len(body["points"]) == points
    assert len(body["plates"]) == 5  # the collection is never cut
    assert (len(body["months"]), sum(row["count"] for row in body["months"])) == (months, won)


async def test_plates_refuses_other_periods_and_strangers(
    signed_in_client: SignedInClient, api: httpx2.AsyncClient
) -> None:
    assert (await api.get(PLATES_URL)).status_code == 401
    http = await signed_in_client("ada@example.org")

    response = await http.get(PLATES_URL, params={"period": "2w"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_plates_of_an_empty_account(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    body = await plates(http)

    [first] = body.pop("coming")
    assert first["family"] == "workouts"
    assert (Decimal(first["next"]), Decimal(first["now"])) == (Decimal(1), Decimal(0))
    assert body == {"road": None, "ladder": [], "points": [], "plates": [], "months": []}


async def test_plates_knows_which_lifts_exist(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    unknown = await http.get(PLATES_URL, params={"slug": "no_such_lift"})
    never_done = await plates(http, slug=SQUAT)

    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "exercise_not_found"
    assert never_done["road"] is None


async def test_the_road_has_the_goal_of_today_and_of_the_exercise_page(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    """Also for a lift held for pain: Today leaves it out, Progress keeps it."""
    http = await signed_in_client("ada@example.org")
    await weekly_squats(http, "70", "72.5", "75", "77.5")

    road = (await plates(http))["road"]
    board = (await http.get("/api/v1/progress/board")).json()
    page = await progress(http, SQUAT)

    assert [road["goal"]] == board["nearly"]  # no workout chosen: the squat is nearly yours
    assert road["goal"] == page["goal"]
    assert road["pace_weeks"] == page["pace_weeks"] == 1

    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document(name="Second plan"))
    await train(http, plan, MONDAY + timedelta(days=1), SQUAT, [{"kg": "77.5", "pain": 6}])
    # Today holds the weights of the workout it shows.
    chosen = {"plan_id": plan["id"], "workout_id": "day-a"}
    held = (await http.get("/api/v1/progress/board", params=chosen)).json()

    assert (held["goal"]["slug"], held["nearly"]) == (None, [])
    assert (await plates(http))["road"]["goal"] == road["goal"]


async def test_plates_are_in_pounds_for_a_pound_user(
    signed_in_client: SignedInClient, thursday: None
) -> None:
    http = await signed_in_client("ada@example.org")
    settings = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**settings, "units": "lb"})
    await weekly_squats(http, "61.235", "68.039")  # 135 and 150 lb

    body = await plates(http)

    road = body["road"]
    assert road["last"]["won_on"] == "2026-12-07"
    assert Decimal(road["last"]["value"]) == 140
    assert Decimal(road["goal"]["next"]) == 160
    assert Decimal(road["far"]) == 180
    assert [Decimal(value) for value in body["ladder"]] == [140, 160]
    assert [Decimal(point["kg"]) for point in body["points"]] == [
        Decimal("61.235"),
        Decimal("68.039"),
    ]


async def test_plates_keeps_a_deleted_custom_exercise(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    slug = (await http.post("/api/v1/exercises", json=CUSTOM)).json()["slug"]
    await train(http, plan, MONDAY, slug, [{"kg": "40"}])
    assert (await http.delete(f"/api/v1/exercises/{slug}")).status_code == 204

    road = (await plates(http, slug=slug))["road"]

    assert (road["slug"], road["name"]) == (slug, None)
    assert Decimal(road["goal"]["next"]) == 50
