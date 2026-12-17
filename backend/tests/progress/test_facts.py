"""Reading the log for plates, blocks and totals: what counts, the order, the stacks."""

from datetime import timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx2
import pytest

from conftest import SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.progress.facts import (
    by_lift,
    load_facts,
    recent_stacks,
    records_of,
    totals_of,
)
from gymtracker.workouts.models import WorkoutSession
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    create_plan,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")
UTC = ZoneInfo("UTC")
DAY = timedelta(days=2)


async def user_of(http: httpx2.AsyncClient) -> UUID:
    return UUID((await http.get("/api/v1/auth/me")).json()["id"])


async def log(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    day: int,
    sets: list[dict[str, Any]],
    *,
    status: str = "finished",
    workout: int = 0,
) -> str:
    """One session `day` x 2 days after Monday, with sets built from `(kwargs)` of set_payload."""
    started = MONDAY + DAY * day
    session = session_payload(plan, workout, started_at=started, status=status)
    payloads = [
        set_payload(session["id"], started_at=started + timedelta(minutes=5 + 3 * n), **extra)
        for n, extra in enumerate(sets)
    ]
    result = await sync(http, [session], payloads)
    assert result["rejected"] == [], result
    return str(session["id"])


async def facts_of(http: httpx2.AsyncClient, **kwargs: Any) -> Any:
    async with user_db(await user_of(http)) as db:
        return await load_facts(db, UTC, **kwargs)


async def test_load_facts_reads_finished_working_sets_in_order(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    # Written newest first: the order of reading is by when the sessions started.
    await log(http, plan, 1, [{"kg": "65"}, {"kg": "66", "index": 1, "set_id": None}])
    await log(http, plan, 0, [{"kg": "60"}])
    await log(http, plan, 2, [{"kg": "99"}], status="active")  # not finished: not read
    await log(http, plan, 3, [{"kg": "70", "item_id": "a-row", "slug": ROW}])

    facts = await facts_of(http)

    assert [(f.fact.slug, f.fact.kg, f.fact.session) for f in facts] == [
        (SQUAT, Decimal(60), 0),
        (SQUAT, Decimal(65), 1),
        (SQUAT, Decimal(66), 1),
        (ROW, Decimal(70), 0),  # sessions are numbered per lift
    ]
    assert facts[0].day == MONDAY.date()
    assert set(by_lift(facts)) == {SQUAT, ROW}
    only_rows = await facts_of(http, slugs=[ROW])
    assert [f.fact.slug for f in only_rows] == [ROW]


async def test_warmups_never_count(signed_in_client: SignedInClient) -> None:
    """ADR 0005 row 12: a 90 x 1 warm-up and an 80 x 8 working set: best 80."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log(http, plan, 0, [{"kg": "90", "reps": 1, "kind": "warmup"}, {"kg": "80", "reps": 8}])

    facts = await facts_of(http)

    assert [f.fact.kg for f in facts] == [Decimal(80)]
    assert totals_of(facts).sets == 1
    assert totals_of(facts).volume_kg == Decimal(640)


async def test_swapped_set_counts_for_the_lift_done(signed_in_client: SignedInClient) -> None:
    """ADR 0005 row 14: a squat item done as a row: the set is the row's, not the squat's."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log(http, plan, 0, [{"kg": "50", "item_id": "a-squat", "slug": ROW}])

    lifts = by_lift(await facts_of(http))

    assert set(lifts) == {ROW}
    assert [f.kg for f in lifts[ROW]] == [Decimal(50)]


async def test_removed_sets_are_not_read(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log(http, plan, 0, [{"kg": "60", "deleted": True}, {"kg": "62", "index": 1}])

    assert [f.fact.kg for f in await facts_of(http)] == [Decimal(62)]


async def test_through_a_session_ends_the_history_there(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    first = await log(http, plan, 0, [{"kg": "60"}])
    await log(http, plan, 1, [{"kg": "70"}])
    async with user_db(await user_of(http)) as db:
        session = await db.get(WorkoutSession, UUID(first))
        assert session is not None
        facts = await load_facts(db, UTC, through=session)

    assert [f.fact.kg for f in facts] == [Decimal(60)]


async def test_totals_count_finished_only(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log(http, plan, 0, [{"kg": "60", "reps": 5}, {"kg": "60", "reps": 5, "index": 1}])
    await log(http, plan, 1, [{"kg": None, "reps": 12}])  # bodyweight: a set, no weight
    await log(http, plan, 2, [{"kg": "100"}], status="active")
    await log(http, plan, 3, [{"kg": "100"}], status="abandoned")

    totals = totals_of(await facts_of(http))

    assert (totals.workouts, totals.sets, totals.volume_kg) == (2, 3, Decimal(600))


async def test_one_sided_set_is_one_block(signed_in_client: SignedInClient) -> None:
    """The two halves of a set share session, item and position: one block, one set."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    each = {"item_id": "a-row", "slug": ROW, "kg": "20"}
    await log(
        http,
        plan,
        0,
        [
            {**each, "index": 0, "side": "left"},
            {**each, "index": 0, "side": "right"},
            {**each, "index": 1, "side": "left"},
            {**each, "index": 1, "side": "right"},
        ],
    )

    facts = await facts_of(http)
    async with user_db(await user_of(http)) as db:
        [stack] = await recent_stacks(db, UTC, 5, facts)

    assert len(facts) == 4
    assert stack.blocks == [False, False]
    totals = totals_of(facts)
    assert (totals.sets, totals.volume_kg) == (2, Decimal(20 * 8 * 4))


async def test_stacks_oldest_first_with_records(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    ids = [
        await log(http, plan, 0, [{"kg": "60"}, {"kg": "60", "index": 1}]),
        await log(
            http, plan, 1, [{"kg": "62"}, {"kg": "70", "index": 1}, {"kg": "70", "index": 2}]
        ),
        await log(http, plan, 2, [{"kg": "65"}], workout=1),  # another workout, no record
    ]

    facts = await facts_of(http)
    async with user_db(await user_of(http)) as db:
        stacks = await recent_stacks(db, UTC, 2, facts)
        everything = await recent_stacks(db, UTC, 9)

    assert [str(s.session_id) for s in stacks] == ids[1:]  # the newest two, oldest first
    assert [(s.workout_name, s.blocks) for s in everything] == [
        ("Day A", [False, False]),
        # 70 reached the session's best at its second set: the first set to do it is the record.
        ("Day A", [False, True, False]),
        ("Day B", [False]),
    ]
    assert len(records_of(facts)) == 1


async def test_a_block_is_brass_if_either_half_is_the_record(
    signed_in_client: SignedInClient,
) -> None:
    """The record is the first set to take both sides to a new best. It can be the half done
    first (the other side was already there) or the half done last; the block is brass both ways."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    each = {"item_id": "a-row", "slug": ROW}

    def half(index: int, side: str, kg: str) -> dict[str, Any]:
        return {**each, "index": index, "side": side, "kg": kg}

    await log(http, plan, 0, [half(0, "left", "20"), half(0, "right", "20")])
    await log(
        http,
        plan,
        1,
        [half(0, "right", "25"), half(1, "left", "25"), half(1, "right", "25")],
    )
    await log(http, plan, 2, [half(0, "left", "30"), half(0, "right", "30")])

    facts = await facts_of(http)
    async with user_db(await user_of(http)) as db:
        stacks = await recent_stacks(db, UTC, 5, facts)

    # Day 2: the left half of the second set reached 25 first; its right half came after it.
    # Day 3: the right half, done last, took the lift to 30.
    assert [s.blocks for s in stacks] == [[False], [False, True], [True]]
