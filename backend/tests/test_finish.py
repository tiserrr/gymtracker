"""Finishing a session: the summary, records, learned time corrections, and plan changes made
while the session was going on (Review Focus 4)."""

from datetime import timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import MakeUser, SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.workouts.finish import add_time_ratio
from workouts_support import (
    MONDAY,
    PLANS,
    SQUAT,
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
