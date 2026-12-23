"""Finishing a session: the summary, records, learned time corrections, and plan changes made
while the session was going on (Review Focus 4)."""

from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import MakeUser, SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.workouts import finish
from gymtracker.workouts.finish import add_time_ratio
from workouts_support import (
    MONDAY,
    PLANK,
    PLANS,
    SQUAT,
    counted_queries,
    create_plan,
    log_session,
    plan_document,
    prepare,
    session_payload,
    set_payload,
    sync,
)


async def summary_of(http: Any, session_id: str) -> dict[str, Any]:
    response = await http.get(f"/api/v1/sessions/{session_id}/summary")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def ratios(owner_engine: AsyncEngine, slug: str = SQUAT) -> list[Decimal]:
    async with owner_engine.connect() as conn:
        found = await conn.scalar(
            text("SELECT ratios FROM time_corrections WHERE exercise_slug = :slug"),
            {"slug": slug},
        )
    return list(found or [])


async def test_summary_marks_heaviest_record(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    first = await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])
    second = await log_session(http, plan, MONDAY + timedelta(days=2), [("62.5", 8), ("62.5", 7)])

    summary = await summary_of(http, second)

    assert summary["duration_s"] == 3600
    assert summary["predicted_s"] == plan["prediction"]["workouts"]["day-a"]["total_s"]
    [squat] = summary["items"]
    assert squat["exercise_slug"] == SQUAT
    # Heavier and a higher estimated max (62.5 x 8), but less total weight lifted than last time.
    assert squat["records"] == ["heaviest", "e1rm"]
    assert Decimal(squat["compared_to_last"]["kg_delta_top"]) == Decimal("2.5")
    assert squat["compared_to_last"]["reps_delta_total"] == 15 - 24
    # The very first session has nothing to beat and nothing to compare with.
    [first_squat] = (await summary_of(http, first))["items"]
    assert first_squat["records"] == []
    assert first_squat["compared_to_last"] is None


async def test_warmups_excluded_from_records(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])
    started = MONDAY + timedelta(days=2)
    session = session_payload(plan, started_at=started)
    heavy_warmup = set_payload(session["id"], started_at=started, kind="warmup", kg="100", reps=1)
    working = [
        set_payload(session["id"], index=n, started_at=started + timedelta(minutes=3 + 3 * n))
        for n in range(3)
    ]
    await sync(http, [session], [heavy_warmup, *working])

    [squat] = (await summary_of(http, session["id"]))["items"]

    assert squat["records"] == []
    assert Decimal(squat["compared_to_last"]["kg_delta_top"]) == 0
    assert squat["compared_to_last"]["reps_delta_total"] == 0


async def test_time_correction_recorded(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    base_squat_s = plan["prediction"]["workouts"]["day-a"]["by_item"]["a-squat"]

    async def slow_session(day: int) -> dict[str, Any]:
        """Predicted from the first set to the last: 3 x 24 s work, 2 x 120 s rest and one
        warm-up (30 s + 60 s rest) = 402 s. This user takes 603 s: ratio 1.5."""
        start = MONDAY + timedelta(days=day)
        session = session_payload(plan, started_at=start)
        sets = [
            set_payload(session["id"], kind="warmup", kg="25", reps=10, started_at=start),
            set_payload(session["id"], index=0, started_at=start + timedelta(seconds=150)),
            set_payload(session["id"], index=1, started_at=start + timedelta(seconds=360)),
            set_payload(session["id"], index=2, started_at=start + timedelta(seconds=573)),
        ]
        await sync(http, [session], sets)
        return session

    first = await slow_session(0)
    assert await ratios(owner_engine) == [Decimal("1.5")]

    # Replaying the finished session (a retry) must not count it twice.
    await sync(http, [first], [])
    assert await ratios(owner_engine) == [Decimal("1.5")]

    await slow_session(2)
    still_learning = (await http.get(f"{PLANS}/{plan['id']}")).json()
    assert still_learning["prediction"]["workouts"]["day-a"]["by_item"]["a-squat"] == base_squat_s

    await slow_session(4)  # the third session: the correction now applies
    assert await ratios(owner_engine) == [Decimal("1.5")] * 3
    learned = (await http.get(f"{PLANS}/{plan['id']}")).json()
    # The factor multiplies the stretch it was measured on (ruling R16): 402 s x 0.5 = 201 s.
    assert learned["prediction"]["workouts"]["day-a"]["by_item"]["a-squat"] == base_squat_s + 201
    prepared = await prepare(http, plan["id"], "day-a")
    assert prepared["prediction"]["by_item"]["a-squat"] == base_squat_s + 201


async def test_time_ratios_keep_the_last_ten(make_user: MakeUser) -> None:
    user = await make_user()
    for n in range(12):
        async with user_db(user.id) as db:
            await add_time_ratio(db, user.id, SQUAT, Decimal(1) + Decimal(n) / 100)

    async with user_db(user.id) as db:
        stored = await db.scalar(text("SELECT ratios FROM time_corrections"))

    assert stored == [Decimal(1) + Decimal(n) / 100 for n in range(2, 12)]


async def test_finish_after_exercise_removed_from_plan(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    prepared = await prepare(http, plan["id"], "day-a")  # cached on the phone

    # While the workout goes on (offline), the squat is removed from the plan on the desktop.
    changed = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": [{"op": "delete", "id": "a-squat"}]},
    )
    assert changed.status_code == 200, changed.text

    template = prepared["session_template"]
    session = {
        **session_payload(plan, started_at=MONDAY),
        "plan_revision_id": template["plan_revision_id"],
        "snapshot": template["workout"],
    }
    sets = [
        set_payload(session["id"], index=n, started_at=MONDAY + timedelta(minutes=3 * n))
        for n in range(3)
    ]
    result = await sync(http, [session], sets)

    assert result["rejected"] == []
    assert len(result["accepted_ids"]) == 4
    summary = await summary_of(http, session["id"])
    assert [item["exercise_slug"] for item in summary["items"]] == [SQUAT]
    detail = (await http.get(f"/api/v1/sessions/{session['id']}")).json()
    assert {s["exercise_slug"] for s in detail["sets"]} == {SQUAT}
    # The session keeps the workout as it was prepared, whatever the plan says now.
    assert detail["snapshot"]["sections"][0]["items"][0]["id"] == "a-squat"
    # The squat's history still counts where the squat is still planned (Day B).
    day_b = await prepare(http, plan["id"], "day-b")
    b_squat = next(i for i in day_b["items"] if i["item_id"] == "b-squat")
    assert b_squat["last"]["date"] == "2026-12-07"


async def test_pace_learned_once_even_if_finished_again(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("60", 8), ("60", 8), ("60", 8)])
    [session_id] = [s["id"] for s in (await http.get("/api/v1/sessions")).json()]
    base = session_payload(plan, started_at=MONDAY, session_id=session_id)

    for hours, status in [(2, "active"), (3, "finished")]:  # reopened, then finished again
        edit = {
            **base,
            "status": status,
            "client_updated_at": (MONDAY + timedelta(hours=hours)).isoformat(),
        }
        assert (await sync(http, [edit]))["accepted_ids"] == [session_id]

    assert len(await ratios(owner_engine)) == 1


async def test_pace_not_learned_again_from_a_set_corrected_alone(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """Fixed from Progress: the set comes without its session (spec §4.6)."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    done = [
        set_payload(session["id"], index=i, started_at=MONDAY + timedelta(minutes=3 * i))
        for i in range(3)
    ]
    await sync(http, [session], done)
    learned = await ratios(owner_engine)
    assert len(learned) == 1

    # Were it learned again, this much longer set would show.
    corrected = done[2] | {
        "completed_at": (MONDAY + timedelta(minutes=30)).isoformat(),
        "client_updated_at": (MONDAY + timedelta(hours=2)).isoformat(),
    }
    assert (await sync(http, sets=[corrected]))["accepted_ids"] == [corrected["id"]]

    assert await ratios(owner_engine) == learned


async def test_pace_compares_only_the_sets_done(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """Two of three planned sets: predicted 2 x 24 s work, one 120 s rest and one warm-up
    (90 s) = 258 s. Done in 387 s: ratio 1.5, not skewed by the set that was skipped."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    sets = [
        set_payload(session["id"], kind="warmup", kg="25", reps=10, started_at=MONDAY),
        set_payload(session["id"], index=0, started_at=MONDAY + timedelta(seconds=150)),
        set_payload(session["id"], index=1, started_at=MONDAY + timedelta(seconds=357)),
    ]

    await sync(http, [session], sets)

    assert await ratios(owner_engine) == [Decimal("1.5")]


# --- Plates, marks and the figures of the summary -----------------------------------------


def won_plates(summary: dict[str, Any]) -> list[tuple[str, Decimal, str | None]]:
    return [(p["family"], Decimal(p["value"]), p["slug"]) for p in summary["plates"]]


async def two_squat_sessions(
    http: Any, plan: dict[str, Any], first: str, second: str, days: int = 2
) -> tuple[str, str]:
    one = await log_session(http, plan, MONDAY, [(first, 8)])
    two = await log_session(http, plan, MONDAY + timedelta(days=days), [(second, 8)])
    return one, two


async def test_summary_plates_won(signed_in_client: SignedInClient, seeded_library: None) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    _, second = await two_squat_sessions(http, plan, "75", "80")

    summary = await summary_of(http, second)
    assert won_plates(summary) == [("weight", Decimal(80), SQUAT)]
    assert summary["plates"][0]["name"]  # the lift's name, in the user's language


async def test_summary_plates_for_a_lift_missing_from_the_library(
    signed_in_client: SignedInClient,
) -> None:
    """No library row means no equipment: like the phone, the default ladder applies."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    _, second = await two_squat_sessions(http, plan, "75", "80")

    summary = await summary_of(http, second)
    assert won_plates(summary) == [("weight", Decimal(80), SQUAT)]
    assert summary["plates"][0]["name"] is None


async def test_summary_plates_for_a_lift_without_a_name(
    signed_in_client: SignedInClient, seeded_library: None, owner_engine: AsyncEngine
) -> None:
    """An exercise with no text in the user's language or in English still has its equipment."""
    async with owner_engine.begin() as conn:
        await conn.execute(text("DELETE FROM exercise_texts"))
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    _, second = await two_squat_sessions(http, plan, "75", "80")

    summary = await summary_of(http, second)
    assert won_plates(summary) == [("weight", Decimal(80), SQUAT)]
    assert summary["plates"][0]["name"] is None


async def test_summary_first_workout_wins_the_first_plate(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """The first session sets the start, so no weight plate; it is workout number 1."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    first, _ = await two_squat_sessions(http, plan, "75", "80")

    summary = await summary_of(http, first)

    assert won_plates(summary) == [("workouts", Decimal(1), None)]
    assert summary["plates"][0]["name"] is None


async def test_summary_after_a_correction(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """Nothing is stored: the 80 typed again as 70 takes its plate away (ADR 0005 row 17)."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("75", 8)])
    started = MONDAY + timedelta(days=2)
    session = session_payload(plan, started_at=started)
    typed = set_payload(session["id"], kg="80", started_at=started + timedelta(minutes=3))
    await sync(http, [session], [typed])
    assert won_plates(await summary_of(http, session["id"])) == [("weight", Decimal(80), SQUAT)]

    corrected = typed | {
        "weight_kg": "70",
        "client_updated_at": (started + timedelta(hours=2)).isoformat(),
    }
    await sync(http, sets=[corrected])

    assert (await summary_of(http, session["id"]))["plates"] == []


async def test_summary_of_an_old_session_uses_its_own_past(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    _, second = await two_squat_sessions(http, plan, "75", "80")
    before = await summary_of(http, second)

    await log_session(http, plan, MONDAY + timedelta(days=4), [("100", 8)])  # later and heavier

    after = await summary_of(http, second)
    assert after == before
    assert won_plates(after) == [("weight", Decimal(80), SQUAT)]
    assert after["totals"]["workouts"] == 2


async def test_summary_several_plates_highest_first(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    _, second = await two_squat_sessions(http, plan, "62.5", "85")

    summary = await summary_of(http, second)

    assert won_plates(summary) == [("weight", Decimal(80), SQUAT), ("weight", Decimal(70), SQUAT)]


async def test_summary_workout_milestones(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """The first workout wins the 1-workout plate and the fifth the 5-workout plate."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    ids = [await log_session(http, plan, MONDAY + timedelta(days=n), [("60", 8)]) for n in range(5)]

    assert won_plates(await summary_of(http, ids[0])) == [("workouts", Decimal(1), None)]
    assert won_plates(await summary_of(http, ids[3])) == []
    assert won_plates(await summary_of(http, ids[4])) == [("workouts", Decimal(5), None)]


async def test_summary_totals_stacks_and_records(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    ids = [
        await log_session(http, plan, MONDAY + timedelta(days=n), [("60", 5)] * 2) for n in range(7)
    ]
    last = await log_session(http, plan, MONDAY + timedelta(days=8), [("60", 5), ("65", 5)])

    summary = await summary_of(http, last)

    assert (summary["sets"], Decimal(summary["volume_kg"])) == (2, Decimal(625))
    assert summary["totals"]["workouts"] == 8
    assert summary["totals"]["sets"] == 16
    assert Decimal(summary["totals"]["volume_kg"]) == 7 * 600 + 625
    assert len(summary["stacks"]) == 6
    assert [s["session_id"] for s in summary["stacks"]] == [*ids[2:], last]
    assert summary["stacks"][-1]["blocks"] == [False, True]
    [record] = summary["record_set_ids"]  # the 65: the first set to reach the session's best
    sets = (await http.get(f"/api/v1/sessions/{last}")).json()["sets"]
    assert record == next(s["id"] for s in sets if Decimal(s["weight_kg"]) == 65)


async def test_best_and_last_best_by_estimated_max(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    """80 x 6 (estimated 96) beats 75 x 7 (92.5) although it has fewer reps and a bigger
    weight; the summary also lists last time's sets."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, MONDAY, [("75", 7), ("70", 8)])
    second = await log_session(http, plan, MONDAY + timedelta(days=2), [("75", 7), ("80", 6)])

    [squat] = (await summary_of(http, second))["items"]

    assert (Decimal(squat["best"]["kg"]), squat["best"]["reps"]) == (Decimal(80), 6)
    assert (Decimal(squat["last_best"]["kg"]), squat["last_best"]["reps"]) == (Decimal(75), 7)
    assert [(Decimal(s["kg"]), s["reps"]) for s in squat["last_sets"]] == [
        (Decimal(75), 7),
        (Decimal(70), 8),
    ]


async def test_best_of_a_timed_exercise_is_the_longest(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    ids = []
    for day, seconds in enumerate([(35, 50), (40, 30)]):
        started = MONDAY + timedelta(days=2 * day)
        session = session_payload(plan, 1, started_at=started)
        sets = [
            set_payload(
                session["id"],
                item_id="b-plank",
                slug=PLANK,
                kg=None,
                reps=None,
                index=n,
                duration_s=held,
                started_at=started + timedelta(minutes=3 * n),
            )
            for n, held in enumerate(seconds)
        ]
        await sync(http, [session], sets)
        ids.append(session["id"])

    [plank] = (await summary_of(http, ids[1]))["items"]

    assert plank["best"]["seconds"] == 40
    assert plank["last_best"]["seconds"] == 50
    assert plank["best"]["kg"] is None


async def test_summary_of_a_first_time_lift_has_no_last_best(
    signed_in_client: SignedInClient, seeded_library: None
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    first = await log_session(http, plan, MONDAY, [("60", 8)])

    [squat] = (await summary_of(http, first))["items"]

    assert squat["last_best"] is None
    assert squat["last_sets"] == []
    assert Decimal(squat["best"]["kg"]) == 60


async def test_finishing_does_not_read_the_history(
    signed_in_client: SignedInClient, seeded_library: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sync finishes each workout without reading the log: the cost per workout is the same
    for 1 and for 30 (nothing grows with the history), and `load_facts` is never called."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())

    async def refuse(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("finishing read the history")

    monkeypatch.setattr(finish, "load_facts", refuse)

    async def finished_workouts(count: int, first_day: int) -> int:
        sessions, sets = [], []
        for n in range(count):
            started = MONDAY + timedelta(days=first_day + n)
            session = session_payload(plan, started_at=started)
            sessions.append(session)
            sets.append(set_payload(session["id"], started_at=started + timedelta(minutes=5)))
        with counted_queries() as statements:
            await sync(http, sessions, sets)
        return len(statements)

    one = await finished_workouts(1, 0)
    two = await finished_workouts(2, 10)  # with history behind it now
    thirty = await finished_workouts(30, 20)

    per_workout = two - one
    assert per_workout > 0
    assert thirty - one == 29 * per_workout
