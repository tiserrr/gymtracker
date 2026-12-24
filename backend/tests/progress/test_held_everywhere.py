"""Held lifts, side by side (spec redesign §5.3): for one account, Today, prepare, the exercise
page and Plates give the same answer for each lift.

The cases are fixtures/held-cases.json, which the phone runs too
(frontend/src/features/today/heldCases.test.ts)."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest

from conftest import FakeClock, SignedInClient
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    create_plan,
    plan_document,
    prepare,
    session_payload,
    set_payload,
    sync,
)

CASES = json.loads((Path(__file__).parents[3] / "fixtures" / "held-cases.json").read_text("utf-8"))[
    "cases"
]


async def trained(
    http: httpx2.AsyncClient, plan: dict[str, Any], at: datetime, slug: str, kg: str, **extra: Any
) -> None:
    session = session_payload(plan, started_at=at)
    done = set_payload(
        session["id"], slug=slug, kg=kg, reps=7, started_at=at + timedelta(minutes=5), **extra
    )
    result = await sync(http, [session], [done])
    # Without consent the set is stored and its pain dropped, and the phone is told.
    assert {r["code"] for r in result["rejected"]} <= {"health_consent_required"}


async def account(http: httpx2.AsyncClient, case: dict[str, Any]) -> dict[str, Any]:
    """Four rising weeks of squat and row (enough for a pace); the case's pain in the last squat."""
    if case["consent"]:
        await http.post("/api/v1/me/consent/health")
    every = case["lighter_every"]
    # From 30 November, so 7 to 13 December is the second week and the next one the third.
    overrides = {"started_on": "2026-11-30", "deload": {"every_weeks": every}} if every else {}
    swap = {"avoid": ROW, "use": SQUAT, "reason": "Invented reason"}
    plan = await create_plan(http, plan_document(substitutions=[swap], **overrides))
    await activate(http, plan["id"])
    for week, (squat, row) in enumerate([("70", "20"), ("72", "21"), ("74", "22"), ("76", "23")]):
        monday = MONDAY + timedelta(weeks=week - 3)
        pain = {"pain": case["pain"]} if week == 3 and case["pain"] is not None else {}
        await trained(http, plan, monday, SQUAT, squat, **pain)
        await trained(http, plan, monday + timedelta(days=1), ROW, row)
    return plan


async def get(http: httpx2.AsyncClient, path: str, **params: str) -> dict[str, Any]:
    response = await http.get(f"/api/v1/{path}", params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
async def test_every_surface_says_the_same(
    case: dict[str, Any],
    signed_in_client: SignedInClient,
    clock: FakeClock,
    seeded_library: None,
) -> None:
    clock.current = datetime.fromisoformat(f"{case['now']}T12:00:00").replace(tzinfo=UTC)
    http = await signed_in_client("ada@example.org")
    plan = await account(http, case)
    held: dict[str, str | None] = case["held"]
    open_lifts = {slug for slug, why in held.items() if why is None}

    # prepare
    for workout_id, expected in case["prepared"].items():
        prepared = await prepare(http, plan["id"], workout_id)
        workout = prepared["session_template"]["workout"]
        slugs = {
            item["id"]: item["exercise"]
            for section in workout["sections"]
            for item in section["items"]
        }
        reasons = {slugs[i["item_id"]]: i["suggestion"]["reason"] for i in prepared["items"]}
        assert (prepared["deload_week"], reasons) == (expected["deload_week"], expected["reasons"])
        # A substitute is held as the lift itself is; one never done is not held.
        for i in prepared["items"]:
            swaps = {sub["slug"]: sub["held"] for sub in i["substitutes"]}
            assert swaps == {slug: held.get(slug) for slug in swaps}
            assert expected["substitutes"].get(slugs[i["item_id"]], {}).items() <= swaps.items()

    # Today: its own answer names the plan; the figures for the workout are the board.
    today = await get(http, "today")
    assert today["plan_id"] == plan["id"]
    board = await get(http, "progress/board", plan_id=plan["id"], workout_id=case["today"])
    shown = {lift["slug"] for lift in [board["goal"], *board["nearly"]]} - {None}
    assert shown == open_lifts

    # The exercise page and Plates
    for slug, why in held.items():
        page = await get(http, f"progress/exercises/{slug}")
        road = (await get(http, "progress/plates", slug=slug))["road"]
        assert (page["held"], road["held"]) == (why, why)
        for answer in (page, road):
            assert (answer["goal"] is None) == (why is not None)
            # Both lifts rise, so each has a pace to show unless it is held.
            assert (answer["pace_weeks"] is None) == (why is not None)
