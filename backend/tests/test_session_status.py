"""A finished workout stays finished until a person reopens it (ADR 0007).

Two devices on one workout: what the server keeps of its status, and what it tells the phone. The
table of cases is shared with the phone's tests. W1 to W4 are the bugs this rule ended: the same
request sequences as in `frontend/src/offline/twoDevices.test.ts`. All of it is invented data.
"""

import asyncio
import json
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx2
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.workouts.sync import SyncIn
from gymtracker.workouts.sync import sync as store
from workouts_support import (
    MONDAY,
    SQUAT,
    activate,
    create_plan,
    iso,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

CASES = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "session-status-cases.json").read_text("utf-8")
)["cases"]


def at(minutes: int | None) -> str | None:
    return None if minutes is None else iso(MONDAY + timedelta(minutes=minutes))


def version(
    session: dict[str, Any], status: str, changed: int, ended: int | None = None, **more: Any
) -> dict[str, Any]:
    """The session as a device sends it: `changed` and `ended` are minutes after its start."""
    return {
        **session,
        "status": status,
        "ended_at": at(ended),
        "client_updated_at": at(changed),
        **more,
    }


async def detail(http: httpx2.AsyncClient, session: dict[str, Any]) -> dict[str, Any]:
    body: dict[str, Any] = (await http.get(f"/api/v1/sessions/{session['id']}")).json()
    return body


def instant(value: str | None) -> str | None:
    return None if value is None else value.replace("Z", "+00:00")


@pytest.fixture
async def http(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("ada@example.org")


@pytest.fixture
async def session(http: httpx2.AsyncClient) -> dict[str, Any]:
    """A workout of today's plan, not sent yet."""
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    return session_payload(plan, started_at=MONDAY, status="active")


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
async def test_status_table(
    http: httpx2.AsyncClient, session: dict[str, Any], case: dict[str, Any]
) -> None:
    stored, sent, kept = case["stored"], case["sent"], case["kept"]
    reopens = {"reopens": sent["reopens"]} if "reopens" in sent else {}
    await sync(
        http,
        [version(session, stored["status"], stored["changed"], stored["ended"])],
    )
    result = await sync(
        http,
        [
            version(
                session,
                sent["status"],
                sent["changed"],
                sent["ended"],
                workout_name="As sent",
                **reopens,
            )
        ],
    )

    after = await detail(http, session)
    assert (after["status"], instant(after["ended_at"])) == (kept["status"], at(kept["ended"]))
    assert (after["workout_name"] == "As sent") == (kept["fields"] == "sent")
    newest = max(stored["changed"], sent["changed"])
    assert instant(after["client_updated_at"]) == at(newest)
    [told] = result["sessions"]
    assert told == {"id": session["id"], "status": after["status"], "ended_at": after["ended_at"]}


# ---- W1 to W4, as the phone and the tablet send them


async def test_w1_w2_a_change_after_the_tablet_finished_leaves_it_finished(
    http: httpx2.AsyncClient, session: dict[str, Any]
) -> None:
    first = set_payload(session["id"], started_at=MONDAY)
    await sync(http, [version(session, "active", 0, reopens=False)], [first])
    await sync(http, [version(session, "finished", 5, 5, reopens=False)])  # the tablet

    # The phone, which has it open still: a set added, then one logged.
    changed = await sync(http, [version(session, "active", 7, reopens=False)])
    later = set_payload(session["id"], index=1, started_at=MONDAY + timedelta(minutes=8))
    logged = await sync(http, [], [later])

    finished = {"id": session["id"], "status": "finished"}
    assert [{k: s[k] for k in finished} for s in changed["sessions"]] == [finished]
    # Only a set was sent: the phone hears of its workout all the same.
    assert [{k: s[k] for k in finished} for s in logged["sessions"]] == [finished]
    after = await detail(http, session)
    assert (after["status"], len(after["sets"])) == ("finished", 2)


async def test_w3_a_finish_without_signal_counts_though_the_tablet_changed_it_later(
    http: httpx2.AsyncClient, session: dict[str, Any], owner_engine: AsyncEngine
) -> None:
    sets = [
        set_payload(session["id"], index=n, started_at=MONDAY + timedelta(minutes=3 * n))
        for n in range(3)
    ]
    await sync(http, [version(session, "active", 0, reopens=False)], sets)
    await sync(http, [version(session, "active", 12, reopens=False)])  # the tablet swaps

    result = await sync(http, [version(session, "finished", 10, 10, reopens=False)])

    assert result["sessions"][0]["status"] == "finished"
    assert (await detail(http, session))["status"] == "finished"
    # It is finished like any other: the pace is learned from it.
    async with owner_engine.connect() as conn:
        learned = await conn.scalar(
            text("SELECT ratios FROM time_corrections WHERE exercise_slug = :slug"),
            {"slug": SQUAT},
        )
    assert len(learned or []) == 1


async def test_w4_a_reopened_workout_stays_open_for_the_tablet(
    http: httpx2.AsyncClient, session: dict[str, Any]
) -> None:
    await sync(http, [version(session, "finished", 5, 5, reopens=False)])
    snapshot = json.loads(json.dumps(session["snapshot"]))
    squat = snapshot["sections"][0]["items"][0]
    squat["sets"].append({**squat["sets"][-1], "id": "added-1"})

    result = await sync(http, [version(session, "active", 9, snapshot=snapshot, reopens=True)])

    assert result["sessions"] == [{"id": session["id"], "status": "active", "ended_at": None}]
    after = await detail(http, session)
    assert after["status"] == "active"
    # What the tablet needs to show the added set.
    assert after["snapshot"]["sections"][0]["items"][0]["sets"][-1]["id"] == "added-1"


# ---- Two requests at the same moment


@pytest.mark.parametrize("first", ["the finish", "the change"])
async def test_two_devices_at_the_same_moment(
    http: httpx2.AsyncClient, session: dict[str, Any], first: str
) -> None:
    """The second request waits for the first one's row, and decides by what that one left."""
    user_id = UUID((await http.get("/api/v1/auth/me")).json()["id"])
    await sync(http, [version(session, "active", 0)])
    finish = version(session, "finished", 10, 10, reopens=False)
    change = version(session, "active", 12, reopens=False)
    one, two = (finish, change) if first == "the finish" else (change, finish)

    async with user_db(user_id) as db:
        await store(db, user_id, SyncIn.model_validate({"sessions": [one]}), MONDAY)
        other = asyncio.create_task(sync(http, [two]))
        await asyncio.sleep(0.3)
        assert not other.done()
    result = await other

    assert result["sessions"][0]["status"] == "finished"
    assert (await detail(http, session))["status"] == "finished"
