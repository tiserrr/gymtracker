"""Preparing a workout: last time, suggestions, warm-ups, deload weeks and substitutes."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx2

from conftest import SignedInClient
from workouts_support import (
    MONDAY,
    PLANS,
    PREPARE,
    ROW,
    SQUAT,
    counted_queries,
    create_plan,
    log_session,
    plan_document,
    prepare,
    reps_set,
    session_payload,
    set_payload,
    sync,
)

TODAY = date(2026, 12, 10)  # the test clock's date (a Thursday)
NOW = datetime(2026, 12, 10, 11, 30, tzinfo=UTC)  # half an hour before the test clock


def item(prepared: dict[str, Any], item_id: str) -> dict[str, Any]:
    found: dict[str, Any] = next(i for i in prepared["items"] if i["item_id"] == item_id)
    return found


def kgs(sets: list[dict[str, Any]]) -> list[Decimal | None]:
    return [None if s["kg"] is None else Decimal(s["kg"]) for s in sets]


async def test_prepare_uses_last_finished_session(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])
    # A later session that is still going on (or was never finished) does not count.
    await log_session(http, plan, MONDAY + timedelta(days=2), [("100", 1)], status="active")

    prepared = await prepare(http, plan["id"], "day-a")

    squat = item(prepared, "a-squat")
    assert squat["exercise"]["slug"] == SQUAT
    assert squat["last"]["date"] == "2026-12-07"
    assert kgs(squat["last"]["sets"]) == [Decimal(60)] * 3
    assert [s["reps"] for s in squat["last"]["sets"]] == [8, 8, 8]
    # Every set reached the top of 6-8: +5 kg (barbell, lower body), back to 6 reps.
    assert squat["suggestion"]["reason"] == "increase"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal(65)] * 3
    assert [s["reps"] for s in squat["suggestion"]["sets"]] == [6, 6, 6]
    # Warm-up: 40% of last time's heaviest working set (60 -> 24), rounded to the 2.5 kg step.
    assert [(Decimal(w["kg"]), w["reps"]) for w in squat["warmups"]] == [(Decimal(25), 10)]
    assert Decimal(squat["step_kg"]) == Decimal("2.5")
    assert prepared["deload_week"] is False
    assert prepared["session_template"]["plan_revision_id"] == plan["revision_id"]
    assert prepared["session_template"]["workout"]["id"] == "day-a"
    # The prediction counts the warm-up sets prepared (one, as the plan's own estimate assumes).
    plan_squat = plan["prediction"]["workouts"]["day-a"]["by_item"]["a-squat"]
    assert prepared["prediction"]["by_item"]["a-squat"] == plan_squat


async def test_prepare_no_history(signed_in_client: SignedInClient, seeded_library: None) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    prepared = await prepare(http, plan["id"], "day-b")

    squat = item(prepared, "b-squat")
    assert squat["last"] is None
    # No planned weight and no history: the warm-up keeps its reps, the user types the weight.
    assert squat["warmups"] == [{"kg": None, "reps": 10}]
    # ...and it counts in the time, as in the plan's own estimate.
    plan_squat = plan["prediction"]["workouts"]["day-b"]["by_item"]["b-squat"]
    assert prepared["prediction"]["by_item"]["b-squat"] == plan_squat
    assert squat["suggestion"]["reason"] == "no_history"
    assert squat["suggestion"]["sets"] == [{"kg": None, "reps": 8}]
    plank = item(prepared, "b-plank")
    assert plank["warmups"] == []
    assert plank["suggestion"]["sets"] == [{"kg": None, "reps": None}]


async def test_prepare_first_time_uses_planned_weight_for_warmups(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    assert squat["suggestion"]["reason"] == "no_history"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal(60)] * 3
    assert [(Decimal(w["kg"]), w["reps"]) for w in squat["warmups"]] == [(Decimal(25), 10)]


async def test_prepare_deload_week_halves_sets(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    deload = {"every_weeks": 7, "set_factor": 0.5}
    # Today is the first day of week 7 (6 whole weeks after the start): a deload week.
    in_week_7 = plan_document(started_on=str(TODAY - timedelta(weeks=6)), deload=deload)
    in_week_6 = plan_document(
        started_on=str(TODAY - timedelta(weeks=6) + timedelta(days=1)), deload=deload
    )
    deload_plan = await create_plan(http, in_week_7)
    normal_plan = await create_plan(http, in_week_6)
    await log_session(http, deload_plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])

    prepared = await prepare(http, deload_plan["id"], "day-a")
    normal = await prepare(http, normal_plan["id"], "day-a")

    assert prepared["deload_week"] is True
    squat = item(prepared, "a-squat")
    assert squat["suggestion"]["reason"] == "deload"
    # Half of three sets, rounded up, at last time's weight.
    assert kgs(squat["suggestion"]["sets"]) == [Decimal(60)] * 2
    assert normal["deload_week"] is False
    assert len(item(normal, "a-squat")["suggestion"]["sets"]) == 3

    # The session snapshot and the predicted time have the deload week's two sets too.
    def squat_sets(prepared: dict[str, Any]) -> int:
        main = prepared["session_template"]["workout"]["sections"][0]
        return len(main["items"][0]["sets"])

    assert squat_sets(prepared) == 2
    assert squat_sets(normal) == 3
    # One working set (24 s) and its 120 s rest fewer.
    deload_s = prepared["prediction"]["by_item"]["a-squat"]
    assert deload_s == normal["prediction"]["by_item"]["a-squat"] - 24 - 120


async def test_prepare_lists_substitutes(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    swap = {"avoid": SQUAT, "use": "dumbbell_lunges", "reason": "Invented reason"}
    plan = await create_plan(http, plan_document(substitutions=[swap]))

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    slugs = [s["slug"] for s in squat["substitutes"]]
    # The library's swaps for the squat, and the plan's own substitution table.
    assert {"goblet_squat", "leg_press", "hack_squat", "dumbbell_lunges"} <= set(slugs)
    assert len(slugs) == len(set(slugs))
    assert all(s["name"] for s in squat["substitutes"])


async def test_prepare_substitutes_carry_their_reason(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    swaps = [
        {"avoid": SQUAT, "use": "dumbbell_lunges", "reason": "Invented reason"},
        {"avoid": SQUAT, "use": "leg_extensions", "reason": ""},
    ]
    plan = await create_plan(http, plan_document(substitutions=swaps))

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    reasons = {s["slug"]: s["reason"] for s in squat["substitutes"]}
    # The library's own sentence (English, the fallback), then the plan's; empty is null.
    assert reasons["leg_press"] == (
        "A machine supports the back, so you can train the legs without a bar on the shoulders."
    )
    assert reasons["dumbbell_lunges"] == "Invented reason"
    assert reasons["leg_extensions"] is None  # a plan rule without a reason


async def test_prepare_other_users_plan_is_not_found(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    plan = await create_plan(ada, plan_document())

    response = await ben.post(PREPARE, json={"plan_id": plan["id"], "workout_id": "day-a"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "plan_not_found"
    unknown = await ada.post(PREPARE, json={"plan_id": plan["id"], "workout_id": "nope"})
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "workout_not_found"


async def test_prepare_one_sided_sets_progress_on_the_weaker_side(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """Both halves of an "each" set share a position; the weaker one decides the next step."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    done = [(0, "left", 12), (0, "right", 12), (1, "left", 12), (1, "right", 10)]
    sets = [
        set_payload(
            session["id"],
            item_id="a-row",
            slug=ROW,
            index=index,
            kg="20",
            reps=reps,
            side=side,
            started_at=MONDAY + timedelta(minutes=n),
        )
        for n, (index, side, reps) in enumerate(done)
    ]
    await sync(http, [session], sets)

    row = item(await prepare(http, plan["id"], "day-a"), "a-row")

    assert [(s["side"], s["reps"]) for s in row["last"]["sets"]] == [
        ("left", 12),
        ("right", 12),
        ("left", 12),
        ("right", 10),
    ]
    # The right arm missed the top of 10-12 in the second set: same weight, one more rep.
    assert row["suggestion"]["reason"] == "same_more_reps"
    assert kgs(row["suggestion"]["sets"]) == [Decimal(20), Decimal(20)]
    assert [s["reps"] for s in row["suggestion"]["sets"]] == [12, 11]


async def test_prepare_and_summary_for_bodyweight_exercise(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """Review Focus 5: no weight (0 or none) gives no warm-ups, no increase and no crash."""
    http = await signed_in_client("ada@example.org")
    workout = {
        "id": "bw",
        "name": "Bodyweight",
        "sections": [
            {
                "id": "bw-main",
                "items": [
                    {
                        "type": "exercise",
                        "id": "bw-pushups",
                        "exercise": "pushups",
                        "warmup": {"enabled": True},
                        "sets": [reps_set(f"bw-{n}", 10, 12, "0") for n in range(2)],
                    }
                ],
            }
        ],
    }
    plan = await create_plan(http, plan_document(workouts=[workout]))
    first = await prepare(http, plan["id"], "bw")
    assert item(first, "bw-pushups")["warmups"] == []

    for day, (kg, reps) in enumerate([("0", 12), (None, 12)]):
        start = MONDAY + timedelta(days=2 * day)
        session = session_payload(plan, started_at=start)
        sets = [
            set_payload(
                session["id"],
                item_id="bw-pushups",
                slug="pushups",
                index=n,
                kg=kg,
                reps=reps,
                started_at=start + timedelta(minutes=2 * n),
            )
            for n in range(2)
        ]
        assert (await sync(http, [session], sets))["rejected"] == []

    pushups = item(await prepare(http, plan["id"], "bw"), "bw-pushups")
    assert pushups["warmups"] == []
    # Top of the range on both sets, but no weight to add: same (no) weight, reps capped.
    assert pushups["suggestion"]["reason"] == "same_more_reps"
    assert [s["reps"] for s in pushups["suggestion"]["sets"]] == [12, 12]
    assert all(s["kg"] is None for s in pushups["suggestion"]["sets"])
    summary = (await http.get(f"/api/v1/sessions/{session['id']}/summary")).json()
    [summary_item] = summary["items"]
    assert summary_item["records"] == []
    assert summary_item["compared_to_last"] == {"kg_delta_top": None, "reps_delta_total": 0}


LB_SETTINGS: dict[str, Any] = {
    "units": "lb",
    "timezone": "UTC",
    "locale": "en",
    "increments": {
        "barbell": 2.5,
        "dumbbell": 2.0,
        "machine": 5.0,
        "cable": 2.5,
        "kettlebell": 4.0,
        "other": 1.0,
    },
    "default_seconds_per_rep": 3.0,
    "default_setup_s": 60,
}
POUNDS_135 = "61.235"  # 135 lb, as the app stores it (kg, 3 places)


def squat_plan_with_step(increment_kg: str) -> dict[str, Any]:
    """The test plan with the squat's own weight step, so an increase is easy to predict."""
    document = plan_document()
    squat = document["workouts"][0]["sections"][0]["items"][0]
    squat["progression"] = {"increment_kg": increment_kg}
    return document


async def test_prepare_lb_user_keeps_135(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """Review Focus 3: a weight the rule does not change comes back exactly as logged."""
    http = await signed_in_client("ada@example.org")
    assert (await http.put("/api/v1/me/settings", json=LB_SETTINGS)).status_code == 200
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [(POUNDS_135, 7)] * 3)

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    assert squat["suggestion"]["reason"] == "same_more_reps"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal(POUNDS_135)] * 3
    # Warm-up: 40% of 135 lb is 54 lb, rounded to the 5 lb step: 55 lb.
    assert [(Decimal(w["kg"]), w["reps"]) for w in squat["warmups"]] == [(Decimal("24.948"), 10)]


async def test_prepare_lb_user_increase_lands_on_a_pound_step(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    assert (await http.put("/api/v1/me/settings", json=LB_SETTINGS)).status_code == 200
    plan = await create_plan(http, squat_plan_with_step("2.5"))
    await log_session(http, plan, MONDAY, [(POUNDS_135, 8)] * 3)

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    # 135 lb + 2.5 kg is 140.5 lb, rounded to the 5 lb step: 140 lb.
    assert squat["suggestion"]["reason"] == "increase"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal("63.503")] * 3


async def test_prepare_kg_user_unchanged_weight_is_not_rounded(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """A weight typed off the step (61 kg on a 2.5 kg bar) is not pulled to 60."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("61", 7)] * 3)

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    assert squat["suggestion"]["reason"] == "same_more_reps"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal(61)] * 3
    # The warm-up is still rounded to the kg step: 40% of 61 is 24.4, so 25.
    assert [(Decimal(w["kg"]), w["reps"]) for w in squat["warmups"]] == [(Decimal(25), 10)]


async def test_prepare_kg_user_increase_still_rounds_to_the_kg_step(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, squat_plan_with_step("2"))
    await log_session(http, plan, MONDAY, [("60", 8)] * 3)

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    # 60 + 2 = 62, rounded to the 2.5 kg barbell step: 62.5.
    assert squat["suggestion"]["reason"] == "increase"
    assert kgs(squat["suggestion"]["sets"]) == [Decimal("62.5")] * 3


async def test_marks_after_three_sessions(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for day, kg in enumerate(["60", "70", "65"]):
        await log_session(http, plan, MONDAY + timedelta(days=2 * day), [(kg, 8)])

    prepared = await prepare(http, plan["id"], "day-a")

    squat = item(prepared, "a-squat")
    assert Decimal(squat["marks"]["start_kg"]) == 60
    assert Decimal(squat["marks"]["left_kg"]) == Decimal(squat["marks"]["right_kg"]) == 70
    assert squat["marks"]["sessions"] == 3
    assert squat["marks"]["reps"] == 8
    assert (squat["marks"]["seconds"], squat["marks"]["meters"]) == (None, None)


async def test_marks_none_for_a_new_lift(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8)])

    prepared = await prepare(http, plan["id"], "day-a")

    assert item(prepared, "a-row")["marks"] is None  # never done
    assert item(prepared, "a-row")["substitute_marks"] == {}  # nothing of its swaps either


async def test_marks_for_a_substitute(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """A swap the user may choose arrives with its own marks, so the phone can reward it."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    sets = [
        set_payload(
            session["id"],
            slug="leg_press",
            kg=kg,
            index=n,
            started_at=MONDAY + timedelta(minutes=3 * n),
        )
        for n, kg in enumerate(["100", "120"])
    ]
    await sync(http, [session], sets)

    squat = item(await prepare(http, plan["id"], "day-a"), "a-squat")

    assert squat["marks"] is None  # the squat itself was never done
    assert set(squat["substitute_marks"]) == {"leg_press"}  # goblet squat and the rest: no history
    leg_press = squat["substitute_marks"]["leg_press"]
    assert Decimal(leg_press["start_kg"]) == 120  # the best after the first session
    assert leg_press["sessions"] == 1


async def test_prepare_totals_and_stacks(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for day in range(7):
        await log_session(http, plan, MONDAY + timedelta(days=day), [("60", 5), ("60", 5)])
    await log_session(http, plan, MONDAY + timedelta(days=9), [("99", 5)], status="active")

    prepared = await prepare(http, plan["id"], "day-a")

    totals = prepared["totals"]
    assert (totals["workouts"], totals["sets"]) == (7, 14)
    assert Decimal(totals["volume_kg"]) == 7 * 2 * 60 * 5
    assert len(prepared["stacks"]) == 5  # the last 5, oldest first
    assert [s["date"] for s in prepared["stacks"]] == [
        (MONDAY + timedelta(days=d)).date().isoformat() for d in range(2, 7)
    ]
    assert prepared["stacks"][0]["blocks"] == [False, False]


async def test_prepare_query_count_does_not_grow_with_exercises(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    slugs = [SQUAT, ROW, "plank", "pushups", "goblet_squat", "leg_press", "hack_squat"]

    def workout(workout_id: str, weekday: int, count: int) -> dict[str, Any]:
        items = [
            {
                "type": "exercise",
                "id": f"{workout_id}-{n}",
                "exercise": slug,
                "sets": [reps_set(f"{workout_id}-{n}-0", 6, 8, "20")],
            }
            for n, slug in enumerate(slugs[:count])
        ]
        sections = [{"id": f"{workout_id}-main", "items": items}]
        return {"id": workout_id, "name": workout_id, "weekday": weekday, "sections": sections}

    plan = await create_plan(
        http, plan_document(workouts=[workout("one", 0, 1), workout("many", 2, len(slugs))])
    )
    await log_session(http, plan, MONDAY, [("60", 8)])
    await prepare(http, plan["id"], "one")  # the first call also warms caches (the library)

    with counted_queries() as one:
        await prepare(http, plan["id"], "one")
    with counted_queries() as many:
        await prepare(http, plan["id"], "many")

    assert len(many) == len(one)


# --- An open workout, prepared again for another device -------------------------------------


async def again(http: httpx2.AsyncClient, session_id: str) -> dict[str, Any]:
    response = await http.get(f"/api/v1/sessions/{session_id}/prepared")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def change(http: httpx2.AsyncClient, plan: dict[str, Any], *ops: dict[str, Any]) -> None:
    changed = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": list(ops), "reason": "Test"},
    )
    assert changed.status_code == 200, changed.text


async def test_an_open_workout_is_prepared_from_the_plan_it_was_started_with(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    started = await prepare(http, plan["id"], "day-a")
    await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])
    open_id = await log_session(http, plan, NOW, [("65", 6)], status="active")
    await change(http, plan, {"op": "delete", "id": "a-row"})

    prepared = await again(http, open_id)

    assert prepared["session_template"] == started["session_template"]
    assert [i["item_id"] for i in prepared["items"]] == ["a-squat", "a-row"]
    # The figures are those of now: what was finished since the phone was last asked counts.
    assert item(prepared, "a-squat")["last"]["date"] == "2026-12-07"
    assert kgs(item(prepared, "a-squat")["suggestion"]["sets"]) == [Decimal(65)] * 3


async def test_an_open_workout_stays_in_the_week_it_was_started_in(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    deload = {"every_weeks": 7, "set_factor": 0.5}
    # Week 7, the lighter one, begins today; the workout was started the evening before.
    plan = await create_plan(
        http, plan_document(started_on=str(TODAY - timedelta(weeks=6)), deload=deload)
    )
    open_id = await log_session(http, plan, NOW - timedelta(days=1), [("60", 8)], status="active")

    assert (await prepare(http, plan["id"], "day-a"))["deload_week"] is True
    prepared = await again(http, open_id)
    assert prepared["deload_week"] is False
    main = prepared["session_template"]["workout"]["sections"][0]
    assert len(main["items"][0]["sets"]) == 3


async def test_an_open_workout_outlives_its_workout_and_its_plan(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    started = await prepare(http, plan["id"], "day-a")
    open_id = await log_session(http, plan, NOW, [("60", 8)], status="active")

    await change(http, plan, {"op": "delete", "id": "day-a"})
    assert (await again(http, open_id))["session_template"] == started["session_template"]
    assert (await http.delete(f"{PLANS}/{plan['id']}")).status_code == 204
    assert (await again(http, open_id))["session_template"] == started["session_template"]


async def test_an_open_workout_without_a_plan_is_prepared_from_its_snapshot(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=NOW, status="active")
    await sync(http, [session | {"plan_id": None, "plan_revision_id": None}])

    prepared = await again(http, session["id"])

    template = prepared["session_template"]
    assert template["plan_revision_id"] is None
    started = await prepare(http, plan["id"], "day-a")
    assert template["workout"] == started["session_template"]["workout"]
    assert item(prepared, "a-squat")["exercise"]["slug"] == SQUAT


async def test_only_a_workout_there_is_can_be_prepared_again(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    answer = await http.get(f"/api/v1/sessions/{uuid4()}/prepared")
    assert answer.status_code == 404
    assert answer.json()["error"]["code"] == "session_not_found"
