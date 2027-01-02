"""Offline sync (Review Focus 1): retries, out-of-order edits and hostile ids.

The phone sends whatever it has not synced yet, possibly twice (a retry after a timeout) and in
any order. Each set must be stored once, the newest client edit must win, and an id that
already belongs to someone else must be refused without being overwritten or revealed.
"""

from datetime import timedelta
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import SignedInClient
from workouts_support import (
    MONDAY,
    SQUAT,
    SYNC,
    create_plan,
    plan_document,
    session_payload,
    set_payload,
    sync,
)


async def stored_set(owner_engine: AsyncEngine, set_id: str) -> dict[str, Any] | None:
    """The row as it is in the database, read past row-level security by the owner role."""
    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT user_id, reps, pain, weight_kg FROM performed_sets WHERE id = :id"),
                {"id": set_id},
            )
        ).first()
    return None if row is None else dict(row._mapping)


async def count_sets(owner_engine: AsyncEngine) -> int:
    async with owner_engine.connect() as conn:
        return int(await conn.scalar(text("SELECT count(*) FROM performed_sets")) or 0)


async def test_same_set_twice_stored_once(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    one_set = set_payload(session["id"], started_at=MONDAY)

    first = await sync(http, [session], [one_set])
    replay = await sync(http, [session], [one_set])  # the response to the first one was lost

    for result in (first, replay):
        assert set(result["accepted_ids"]) == {session["id"], one_set["id"]}
        assert result["rejected"] == []
    assert await count_sets(owner_engine) == 1
    detail = (await http.get(f"/api/v1/sessions/{session['id']}")).json()
    assert [s["id"] for s in detail["sets"]] == [one_set["id"]]


async def test_sets_can_arrive_before_their_session_in_the_body(
    signed_in_client: SignedInClient,
) -> None:
    """Sessions are stored first, so a set and its new session can come in one request."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")

    result = await sync(http, [session], [set_payload(session["id"], started_at=MONDAY)])

    assert len(result["accepted_ids"]) == 2


async def test_added_one_sided_exercise_is_accepted_and_both_sides_are_one_set(
    signed_in_client: SignedInClient,
) -> None:
    """One added during the workout: at the end of the snapshot, its sets numbered after it."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="finished")
    item_id = str(uuid4())
    session["snapshot"]["sections"][-1]["items"].append(
        {
            "type": "exercise",
            "id": item_id,
            "exercise": "dumbbell_row",
            "sets": [
                {
                    "id": f"{item_id}:{index}",
                    "target": {"kind": "reps", "min": 8, "max": 12},
                    "rest_s": 90,
                    "side": "each",
                    "weight_kg": None,
                }
                for index in range(3)
            ],
        }
    )
    sides = [
        set_payload(
            session["id"],
            started_at=MONDAY,
            item_id=item_id,
            slug="dumbbell_row",
            side=side,
        )
        for side in ("right", "left")
    ]

    result = await sync(http, [session], sides)

    assert result["rejected"] == []
    detail = (await http.get(f"/api/v1/sessions/{session['id']}")).json()
    assert detail["snapshot"]["sections"][-1]["items"][-1]["id"] == item_id
    summary = (await http.get(f"/api/v1/sessions/{session['id']}/summary")).json()
    assert summary["sets"] == 1


async def test_older_edit_does_not_overwrite_newer(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    base = set_payload(session["id"], started_at=MONDAY)
    newer = {**base, "reps": 8, "client_updated_at": (MONDAY + timedelta(minutes=5)).isoformat()}
    older = {**base, "reps": 6, "client_updated_at": (MONDAY + timedelta(minutes=1)).isoformat()}
    newest = {**base, "reps": 9, "client_updated_at": (MONDAY + timedelta(minutes=9)).isoformat()}

    await sync(http, [session], [newer])
    late = await sync(http, [], [older])  # an earlier edit that arrives late

    # Accepted (the phone may forget it), but the stored row keeps the newer edit.
    assert late["accepted_ids"] == [base["id"]]
    assert late["rejected"] == []
    assert (await stored_set(owner_engine, base["id"]) or {})["reps"] == 8

    await sync(http, [], [newest])
    assert (await stored_set(owner_engine, base["id"]) or {})["reps"] == 9


@pytest.mark.parametrize("minutes", [-30, 30], ids=["older-than-owner", "newer-than-owner"])
async def test_set_id_of_other_user_rejected_not_overwritten(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine, minutes: int
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    ada_plan = await create_plan(ada, plan_document())
    ben_plan = await create_plan(ben, plan_document())
    ada_session = session_payload(ada_plan, started_at=MONDAY, status="active")
    ada_set = set_payload(ada_session["id"], started_at=MONDAY, reps=8)
    await sync(ada, [ada_session], [ada_set])
    before = await stored_set(owner_engine, ada_set["id"])

    ben_session = session_payload(ben_plan, started_at=MONDAY, status="active")
    stolen = {
        **set_payload(ben_session["id"], started_at=MONDAY, reps=1, kg="999"),
        "id": ada_set["id"],
        # Whether Ben's edit looks older or newer than Ada's must make no difference.
        "client_updated_at": (MONDAY + timedelta(minutes=minutes)).isoformat(),
    }
    result = await sync(ben, [ben_session], [stolen])

    assert result["accepted_ids"] == [ben_session["id"]]
    assert result["rejected"] == [{"id": ada_set["id"], "code": "id_conflict"}]
    assert await stored_set(owner_engine, ada_set["id"]) == before


@pytest.mark.parametrize("minutes", [-30, 30], ids=["older-than-owner", "newer-than-owner"])
async def test_session_id_of_other_user_rejected_not_overwritten(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine, minutes: int
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    ada_plan = await create_plan(ada, plan_document())
    ben_plan = await create_plan(ben, plan_document())
    ada_session = session_payload(ada_plan, started_at=MONDAY, status="active")
    await sync(ada, [ada_session], [])

    stolen = {
        **session_payload(ben_plan, started_at=MONDAY, status="finished"),
        "id": ada_session["id"],
        "client_updated_at": (MONDAY + timedelta(minutes=minutes)).isoformat(),
    }
    # Ben also sends a set for "his" session: it must not attach to Ada's.
    ben_set = set_payload(ada_session["id"], started_at=MONDAY)
    result = await sync(ben, [stolen], [ben_set])

    assert result["accepted_ids"] == []
    assert {"id": ada_session["id"], "code": "id_conflict"} in result["rejected"]
    assert {"id": ben_set["id"], "code": "unknown_session"} in result["rejected"]
    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT status, plan_id::text FROM workout_sessions WHERE id = :id"),
                {"id": ada_session["id"]},
            )
        ).one()
    assert (row.status, row.plan_id) == ("active", ada_plan["id"])
    assert await count_sets(owner_engine) == 0


async def test_session_cannot_point_at_other_users_plan(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    ada_plan = await create_plan(ada, plan_document())

    session = session_payload(ada_plan, started_at=MONDAY)
    result = await sync(ben, [session], [])

    assert result["rejected"] == [{"id": session["id"], "code": "unknown_plan"}]


async def test_session_plan_from_revision_alone(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """A revision names its plan, so it may be sent alone; sent together they must match."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    other = await create_plan(http, plan_document())
    revision_only = {**session_payload(plan, started_at=MONDAY), "plan_id": None}
    mismatched = {**session_payload(plan, started_at=MONDAY), "plan_id": other["id"]}

    result = await sync(http, [revision_only, mismatched])

    assert result["accepted_ids"] == [revision_only["id"]]
    assert result["rejected"] == [{"id": mismatched["id"], "code": "unknown_plan"}]
    async with owner_engine.connect() as conn:
        stored = await conn.scalar(
            text("SELECT plan_id::text FROM workout_sessions WHERE id = :id"),
            {"id": revision_only["id"]},
        )
    assert stored == plan["id"]


async def test_pain_without_consent_dropped(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    painful = set_payload(session["id"], started_at=MONDAY, pain=3)

    result = await sync(http, [session], [painful])

    # The set itself is kept (the phone marks it synced) and told to drop the pain score.
    assert painful["id"] in result["accepted_ids"]
    assert result["rejected"] == [{"id": painful["id"], "code": "health_consent_required"}]
    assert (await stored_set(owner_engine, painful["id"]) or {})["pain"] is None

    await http.post("/api/v1/me/consent/health")
    later = {**painful, "client_updated_at": (MONDAY + timedelta(hours=1)).isoformat()}
    assert (await sync(http, [], [later]))["rejected"] == []
    assert (await stored_set(owner_engine, painful["id"]) or {})["pain"] == 3


async def test_withdrawing_consent_clears_pain(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    painful = set_payload(session["id"], started_at=MONDAY, pain=5)
    await sync(http, [session], [painful])

    assert (await http.delete("/api/v1/me/consent/health")).status_code == 204

    assert (await stored_set(owner_engine, painful["id"]) or {})["pain"] is None


async def test_more_than_500_sets_rejected_422(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    sets = [set_payload(session["id"], started_at=MONDAY, index=n % 50) for n in range(501)]

    response = await http.post(SYNC, json={"sessions": [session], "sets": sets})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "too_many_sets"
    exactly_500 = await http.post(SYNC, json={"sessions": [session], "sets": sets[:500]})
    assert exactly_500.status_code == 200


async def test_invalid_set_rejected_whole_request(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    session_id = str(uuid4())
    bad = set_payload(session_id, started_at=MONDAY, pain=11, note="x" * 501)

    response = await http.post(SYNC, json={"sessions": [], "sets": [bad]})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_sessions_list_detail_and_delete(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    plan = await create_plan(ada, plan_document())
    sessions = [
        session_payload(plan, started_at=MONDAY + timedelta(days=n), status="finished")
        for n in range(3)
    ]
    await sync(ada, sessions, [set_payload(sessions[0]["id"], started_at=MONDAY)])

    newest_first = (await ada.get("/api/v1/sessions", params={"limit": 2})).json()
    assert [s["id"] for s in newest_first] == [sessions[2]["id"], sessions[1]["id"]]
    older = await ada.get("/api/v1/sessions", params={"before": newest_first[-1]["started_at"]})
    assert [s["id"] for s in older.json()] == [sessions[0]["id"]]
    detail = (await ada.get(f"/api/v1/sessions/{sessions[0]['id']}")).json()
    assert detail["workout_name"] == "Day A"
    assert detail["snapshot"]["id"] == "day-a"
    assert len(detail["sets"]) == 1

    for path in (
        f"/api/v1/sessions/{sessions[0]['id']}",
        f"/api/v1/sessions/{sessions[0]['id']}/summary",
    ):
        missing = await ben.get(path)
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "session_not_found"
    assert (await ben.delete(f"/api/v1/sessions/{sessions[0]['id']}")).status_code == 404
    assert (await ada.delete(f"/api/v1/sessions/{sessions[0]['id']}")).status_code == 204
    assert (await ada.get(f"/api/v1/sessions/{sessions[0]['id']}")).status_code == 404


async def test_sessions_paging_keeps_sessions_that_started_together(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    twins = [session_payload(plan, started_at=MONDAY) for _ in range(3)]
    await sync(http, twins)

    seen: list[str] = []
    params: dict[str, str | int] = {"limit": 1}
    while page := (await http.get("/api/v1/sessions", params=params)).json():
        seen += [s["id"] for s in page]
        params = {"limit": 1, "before": page[-1]["started_at"], "before_id": page[-1]["id"]}

    assert sorted(seen) == sorted(t["id"] for t in twins)
    assert len(seen) == 3


async def test_deleted_sets_are_hidden(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="active")
    one_set = set_payload(session["id"], started_at=MONDAY)
    await sync(http, [session], [one_set])

    removed = {
        **one_set,
        "deleted": True,
        "client_updated_at": (MONDAY + timedelta(hours=1)).isoformat(),
    }
    await sync(http, [], [removed])

    assert (await http.get(f"/api/v1/sessions/{session['id']}")).json()["sets"] == []


async def test_export_includes_sessions_with_sets(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY)
    one_set = set_payload(session["id"], started_at=MONDAY)
    await sync(http, [session], [one_set])

    exported = (await http.post("/api/v1/me/export")).json()["sessions"]

    assert [s["id"] for s in exported] == [session["id"]]
    assert [s["id"] for s in exported[0]["sets"]] == [one_set["id"]]


# ---- Fixing a logged set later (spec §4.6; plan 2 Task 4)


async def test_newer_of_two_devices_edits_wins_and_a_repeat_gets_the_same_answer(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """The phone and the desktop both fix the same set; the newest edit wins, whatever order
    the two arrive in, and a repeated request changes nothing and is answered the same."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="finished")
    base = set_payload(session["id"], started_at=MONDAY)
    await sync(http, [session], [base])
    desktop = {**base, "reps": 6, "client_updated_at": (MONDAY + timedelta(days=1)).isoformat()}
    phone = {**base, "reps": 5, "client_updated_at": (MONDAY + timedelta(hours=2)).isoformat()}

    first = await sync(http, [], [desktop])
    late = await sync(http, [], [phone])  # older, arrives later (the phone was offline)
    again = await sync(http, [], [phone])

    assert first == late == again
    assert (first["accepted_ids"], first["rejected"]) == ([base["id"]], [])
    assert (await stored_set(owner_engine, base["id"]) or {})["reps"] == 6


async def test_set_removed_on_another_device_stays_removed_when_an_older_edit_arrives(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="finished")
    base = set_payload(session["id"], started_at=MONDAY)
    await sync(http, [session], [base])
    removed = {
        **base,
        "deleted": True,
        "client_updated_at": (MONDAY + timedelta(days=1)).isoformat(),
    }
    older_fix = {**base, "reps": 9, "client_updated_at": (MONDAY + timedelta(hours=2)).isoformat()}

    await sync(http, [], [removed])
    result = await sync(http, [], [older_fix])

    assert (result["accepted_ids"], result["rejected"]) == ([base["id"]], [])
    assert (await http.get(f"/api/v1/sessions/{session['id']}")).json()["sets"] == []


async def test_finished_reopened_and_finished_again_teaches_the_pace_once(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    """The last set finishes the workout; adding a set reopens it; logging that set finishes it
    again. A corrected session does not teach the pace again (spec §4.6)."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = session_payload(plan, started_at=MONDAY, status="finished")
    sets = [
        set_payload(session["id"], index=n, started_at=MONDAY + timedelta(minutes=3 * n))
        for n in range(3)
    ]
    await sync(http, [session], sets)
    reopened = {
        **session,
        "status": "active",
        "ended_at": None,
        "client_updated_at": (MONDAY + timedelta(hours=2)).isoformat(),
    }
    await sync(http, [reopened])
    extra = set_payload(session["id"], index=3, started_at=MONDAY + timedelta(hours=2))
    finished_again = {
        **session,
        "ended_at": (MONDAY + timedelta(hours=2, minutes=5)).isoformat(),
        "client_updated_at": (MONDAY + timedelta(hours=2, minutes=5)).isoformat(),
    }
    await sync(http, [finished_again], [extra])

    async with owner_engine.connect() as conn:
        learned = await conn.scalar(
            text("SELECT ratios FROM time_corrections WHERE exercise_slug = :slug"),
            {"slug": SQUAT},
        )
    assert len(learned or []) == 1
    detail = (await http.get(f"/api/v1/sessions/{session['id']}")).json()
    assert (detail["status"], len(detail["sets"])) == ("finished", 4)
