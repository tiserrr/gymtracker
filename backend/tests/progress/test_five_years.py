"""Five years of workouts (redesign plan 4, Task 9): every Progress view answers within two
seconds, with as many queries as for a month, one lift or forty.

The history is invented and inserted in bulk: three workouts a week, 24 sets each.
"""

from datetime import UTC, datetime
from time import perf_counter
from typing import Any
from uuid import UUID

import httpx2
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock, SignedInClient
from workouts_support import (
    PREPARE,
    activate,
    counted_queries,
    create_plan,
    history,
    library,
    plan_document,
)

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
FIVE_YEARS, ONE_MONTH = 260, 4  # weeks
LIMIT_S = 2.0
ATTEMPTS = 3  # the fastest counts: a busy machine only ever makes a request slower


async def measure(http: httpx2.AsyncClient, plan_id: str) -> dict[str, tuple[int, float]]:
    """Per view: the number of queries and the fastest of the attempts, in seconds."""
    chosen = {"plan_id": plan_id, "workout_id": "day-a"}
    views: dict[str, tuple[str, str, Any]] = {
        "strength": ("GET", "/api/v1/progress/strength", {"period": "all"}),
        "wall": ("GET", "/api/v1/progress/wall", {"period": "all"}),
        "plates": ("GET", "/api/v1/progress/plates", {"period": "all"}),
        "compare": ("GET", "/api/v1/progress/compare", {"span": "1y"}),
        "time": ("GET", "/api/v1/progress/time", {"period": "all"}),
        "records": ("GET", "/api/v1/progress/records", {}),
        "month": ("GET", "/api/v1/progress/months/2026-11", {}),
        "board": ("GET", "/api/v1/progress/board", chosen),
        "prepare": ("POST", PREPARE, chosen),
    }
    found = {}
    for name, (method, url, params) in views.items():
        counts, times = set(), []
        for _ in range(ATTEMPTS):
            with counted_queries() as statements:
                start = perf_counter()
                response = await http.request(
                    method,
                    url,
                    params=params if method == "GET" else None,
                    json=params if method == "POST" else None,
                )
                times.append(perf_counter() - start)
            assert response.status_code == 200, response.text
            counts.add(len(statements))
        assert len(counts) == 1, (name, counts)
        found[name] = (counts.pop(), min(times))
    return found


@pytest.mark.usefixtures("seeded_library")
async def test_five_years_cost_no_more_queries_than_a_month(
    owner_engine: AsyncEngine, signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    clock.current = NOW
    slugs = await library(owner_engine)
    accounts = {
        "five years, 30 lifts": (FIVE_YEARS, slugs[:30]),
        "a month, 30 lifts": (ONE_MONTH, slugs[:30]),
        "a month, 1 lift": (ONE_MONTH, slugs[:1]),
        "a month, 40 lifts": (ONE_MONTH, slugs),
    }
    measured = {}
    for n, (name, (weeks, lifts)) in enumerate(accounts.items()):
        http = await signed_in_client(f"history-{n}@example.org")
        user_id = UUID((await http.get("/api/v1/auth/me")).json()["id"])
        plan = await create_plan(http, plan_document())
        await activate(http, plan["id"])
        await history(owner_engine, user_id, weeks, lifts)
        # The account holds what it is meant to hold, or the comparison says nothing.
        strength = (await http.get("/api/v1/progress/strength", params={"period": "all"})).json()
        assert (strength["workouts"], len(strength["lifts"])) == (weeks * 3, len(lifts))
        timed = (await http.get("/api/v1/progress/time", params={"period": "all"})).json()
        assert (timed["total"], len(timed["gaps"]), len(timed["sections"])) == (
            weeks * 3,
            min(len(lifts), 6),
            1,
        )
        measured[name] = await measure(http, plan["id"])

    for name, views in measured.items():
        print(name, {view: (queries, round(s, 3)) for view, (queries, s) in views.items()})
    counts = {
        name: {view: queries for view, (queries, _) in views.items()}
        for name, views in measured.items()
    }
    assert all(found == counts["a month, 30 lifts"] for found in counts.values()), counts
    slow = {view: s for view, (_, s) in measured["five years, 30 lifts"].items() if s >= LIMIT_S}
    assert not slow
