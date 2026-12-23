"""Today's figures: the plate, nearly yours, last stacks and plates won (spec §3).

The goal and date rules run against fixtures/today-cases.json, which the phone can run too.
"""

import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

import httpx2
import pytest

from conftest import SignedInClient
from gymtracker.progress.bests import LoggedFact, SetFact
from gymtracker.progress.goals import LiftGoal, choose_goals
from gymtracker.progress.plates import milestone_days, won_days
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    counted_queries,
    create_plan,
    plan_document,
    prepare,
    reps_set,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

BOARD = "/api/v1/progress/board"
ALL = json.loads((Path(__file__).parents[3] / "fixtures" / "today-cases.json").read_text("utf-8"))


def _cases(key: str) -> pytest.MarkDecorator:
    return pytest.mark.parametrize("case", ALL[key], ids=[case["name"] for case in ALL[key]])


# --- The shared cases ---------------------------------------------------------------------


def _lift(slug: str, fraction: float) -> LiftGoal:
    return LiftGoal(
        slug=slug,
        name=slug.title(),
        family="weight",
        next=Decimal(100),
        now=Decimal(90),
        to_go=Decimal(10),
        fraction=fraction,
    )


@_cases("choose_goals")
def test_choose_goals_cases(case: dict[str, Any]) -> None:
    lifts = [_lift(**lift) for lift in case["lifts"]]

    goal, nearly = choose_goals(lifts, case["today"], set(case["held"]), case["workouts"])

    assert goal.slug == case["goal"]
    assert [lift.slug for lift in nearly] == case["nearly"]
    if case["goal"] is None:
        expected = case["workouts_goal"]
        assert (goal.family, goal.name) == ("workouts", None)
        assert (goal.next, goal.now, goal.to_go, goal.fraction) == (
            Decimal(expected["next"]),
            Decimal(expected["now"]),
            Decimal(expected["to_go"]),
            expected["fraction"],
        )
    else:
        assert goal.family == "weight"


def _logged(sessions: list[dict[str, Any]]) -> list[LoggedFact]:
    facts = []
    for number, session in enumerate(sessions):
        day = date.fromisoformat(session["day"])
        session_id = uuid4()
        for index, row in enumerate(session["sets"]):
            fact = SetFact(
                id=f"{number}-{index}",
                session=number,
                slug="lift",
                side=row["side"],
                kg=None if row["kg"] is None else Decimal(row["kg"]),
                reps=row["reps"],
                seconds=None,
                meters=None,
            )
            moment = MONDAY
            facts.append(
                LoggedFact(fact, session_id, day, "item", index, moment, None, moment, None)
            )
    return facts


def _won(pairs: list[list[str]]) -> list[tuple[Decimal, date]]:
    return [(Decimal(value), date.fromisoformat(day)) for value, day in pairs]


@_cases("won_days")
def test_won_days(case: dict[str, Any]) -> None:
    found = won_days(_logged(case["sessions"]), case["equipment"], case["units"])

    assert found == _won(case["won"])


@_cases("milestone_days")
def test_milestone_days(case: dict[str, Any]) -> None:
    sessions = [(date.fromisoformat(s["day"]), Decimal(s["kg"])) for s in case["sessions"]]
    family: Literal["workouts", "lifted"] = case["family"]

    assert milestone_days(sessions, family, case["units"]) == _won(case["won"])


# --- The route ----------------------------------------------------------------------------


async def _log(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    day: int,
    squat: list[tuple[str, int]],
    row: list[tuple[str, int]] | None = None,
    *,
    pain: int | None = None,
) -> str:
    """A finished Day A `day` days after Monday 7 December."""
    started = MONDAY + timedelta(days=day)
    session = session_payload(plan, started_at=started)
    sets: list[dict[str, Any]] = []
    for item_id, slug, done in [("a-squat", SQUAT, squat), ("a-row", ROW, row or [])]:
        for index, (kg, reps) in enumerate(done):
            sets.append(
                set_payload(
                    session["id"],
                    item_id=item_id,
                    slug=slug,
                    index=index,
                    kg=kg,
                    reps=reps,
                    started_at=started + timedelta(minutes=1 + len(sets)),
                    pain=pain,
                )
            )
    result = await sync(http, [session], sets)
    assert result["rejected"] == [], result
    return str(session["id"])


async def _board(
    http: httpx2.AsyncClient, plan: dict[str, Any] | None = None, workout_id: str = "day-a"
) -> dict[str, Any]:
    params = {"plan_id": plan["id"], "workout_id": workout_id} if plan else {}
    response = await http.get(BOARD, params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _figures(goal: dict[str, Any]) -> tuple[Any, ...]:
    numbers = (Decimal(goal["next"]), Decimal(goal["now"]), Decimal(goal["to_go"]))
    return (goal["slug"], goal["family"], *numbers, goal["fraction"])


def _plates(board: dict[str, Any]) -> list[tuple[str, int, str | None, str]]:
    return [
        (p["family"], int(Decimal(p["value"])), p["slug"], p["won_on"]) for p in board["plates"]
    ]


async def test_goal_stacks_and_plates_of_todays_workout(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("60", 8)], [("20", 10)])
    last = await _log(http, plan, 2, [("75", 8)], [("20", 10)])

    board = await _board(http, plan)

    # Squat: 75 on the way from 70 to 80. Row: at its start, nothing of the way to 25.
    assert _figures(board["goal"]) == (SQUAT, "weight", 80, 75, 5, 0.5)
    assert board["goal"]["name"] == "Barbell Squat"
    assert board["nearly"] == []  # the squat is the goal, the row is not half way
    assert [s["session_id"] for s in board["stacks"]][-1] == last
    assert board["stacks"][0]["workout_name"] == "Day A"
    assert _plates(board) == [
        ("weight", 70, SQUAT, "2026-12-09"),
        ("workouts", 1, None, "2026-12-07"),
    ]
    assert board["plates"][0]["name"] == "Barbell Squat"
    assert board["plates_total"] == 2


async def test_without_a_workout_the_goal_is_the_next_workouts_plate(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 2, [("75", 8)])

    board = await _board(http)

    assert _figures(board["goal"]) == (None, "workouts", 5, 2, 3, 0.25)
    assert [lift["slug"] for lift in board["nearly"]] == [SQUAT]


async def test_new_account(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    board = await _board(http)

    assert _figures(board["goal"]) == (None, "workouts", 1, 0, 1, 0)
    assert (board["nearly"], board["stacks"], board["plates"], board["plates_total"]) == (
        [],
        [],
        [],
        0,
    )


async def test_workouts_are_counted_as_finish_counts_them(
    signed_in_client: SignedInClient,
) -> None:
    """A finished session with only warm-ups is not a workout done, here as in Finish."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 1, [("60", 8)])
    session = session_payload(plan, started_at=MONDAY + timedelta(days=2))
    warmup = set_payload(session["id"], kind="warmup", kg="20", reps=10, started_at=MONDAY)
    assert (await sync(http, [session], [warmup]))["rejected"] == []

    board = await _board(http)
    prepared = await prepare(http, plan["id"], "day-a")

    assert _figures(board["goal"]) == (None, "workouts", 5, 2, 3, 0.25)
    assert Decimal(board["goal"]["now"]) == prepared["totals"]["workouts"] == 2
    assert ("workouts", 1, None, "2026-12-07") in _plates(board)


async def test_only_mobility(signed_in_client: SignedInClient) -> None:
    """No weight plate: today's workout is a plank, though the squat is nearly at a plate."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 2, [("75", 8)])
    document = plan_document()
    document["workouts"][1]["sections"][0]["items"].pop()  # leaves the plank
    stretch = await create_plan(http, document)

    board = await _board(http, stretch, "day-b")

    assert board["goal"]["family"] == "workouts"
    assert [lift["slug"] for lift in board["nearly"]] == [SQUAT]


async def test_held_for_pain_gives_no_goal(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 2, [("75", 8)], pain=6)

    board = await _board(http, plan)

    assert board["goal"]["family"] == "workouts"
    assert board["nearly"] == []


async def test_a_painful_lift_of_another_day_is_not_nearly_yours(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    await http.post("/api/v1/me/consent/health")
    plan = await create_plan(http, plan_document())
    await activate(http, plan["id"])
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 2, [("75", 8)], pain=6)

    # Day C is the row alone.
    board = await _board(http, plan, "day-c")

    assert board["nearly"] == []


async def test_lighter_week_is_quiet(signed_in_client: SignedInClient) -> None:
    """The clock says 10 December: the second week from 30 November, so every lift is held."""
    http = await signed_in_client("ada@example.org")
    document = plan_document(started_on="2026-11-30", deload={"every_weeks": 2})
    plan = await create_plan(http, document)
    await _log(http, plan, 0, [("60", 8)])
    await _log(http, plan, 2, [("75", 8)])

    # Day C has no squat, and in a lighter week the squat is not nearly yours either.
    board = await _board(http, plan, "day-c")

    assert board["goal"]["family"] == "workouts"
    assert board["nearly"] == []


async def test_same_day_order(signed_in_client: SignedInClient) -> None:
    """Weights first, heaviest first, then workouts, then lifted."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for day in range(4):
        await _log(http, plan, day, [("60", 8)], [("20", 10)])
    await _log(http, plan, 4, [("80", 40)] * 3, [("25", 10)])

    board = await _board(http)

    assert _plates(board) == [
        ("weight", 80, SQUAT, "2026-12-11"),
        ("weight", 70, SQUAT, "2026-12-11"),
        ("weight", 25, ROW, "2026-12-11"),
        ("workouts", 5, None, "2026-12-11"),
        ("lifted", 10, None, "2026-12-11"),
        ("workouts", 1, None, "2026-12-07"),
    ]


async def test_the_newest_six_stacks_and_24_plates(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    ids = [await _log(http, plan, 0, [("10", 5)])]
    ids.append(await _log(http, plan, 1, [("300", 5)]))  # 29 plates at once
    for day in range(2, 8):
        ids.append(await _log(http, plan, day, [("300", 5)]))

    board = await _board(http)

    assert [s["session_id"] for s in board["stacks"]] == ids[-6:]  # oldest first
    assert len(board["plates"]) == 24
    # 29 squat plates, workouts 1 and 5, lifted 10 tonnes.
    assert board["plates_total"] == 32
    assert _plates(board)[0] == ("lifted", 10, None, "2026-12-14")  # the newest: the 7th day


async def test_pounds(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")
    settings = (await http.get("/api/v1/me/settings")).json()
    saved = await http.put("/api/v1/me/settings", json={**settings, "units": "lb"})
    assert saved.status_code == 200, saved.text
    plan = await create_plan(http, plan_document())
    await _log(http, plan, 0, [("54.431", 8)])  # 120 lb
    await _log(http, plan, 2, [("68.039", 8)])  # 150 lb

    board = await _board(http, plan)

    assert _figures(board["goal"]) == (SQUAT, "weight", 160, 150, 10, 0.5)
    assert _plates(board)[0] == ("weight", 140, SQUAT, "2026-12-09")


async def test_a_lift_without_a_library_row_keeps_its_plates(
    signed_in_client: SignedInClient,
) -> None:
    """A deleted custom exercise: no name, and the plates of "other" equipment, as on the phone."""
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    for day, kg in enumerate(["20", "30"]):
        session = session_payload(plan, started_at=MONDAY + timedelta(days=day))
        gone = set_payload(session["id"], slug="custom-gone", kg=kg, started_at=MONDAY)
        assert (await sync(http, [session], [gone]))["rejected"] == []

    board = await _board(http)

    assert ("weight", 30, "custom-gone", "2026-12-08") in _plates(board)
    assert board["plates"][0]["name"] is None


@pytest.mark.parametrize("params", [{"plan_id": str(uuid4())}, {"workout_id": "day-a"}])
async def test_one_id_alone_is_422(
    signed_in_client: SignedInClient, params: dict[str, str]
) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(BOARD, params=params)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


@pytest.mark.parametrize(
    ("unknown", "code"),
    [("plan_id", "plan_not_found"), ("workout_id", "workout_not_found")],
)
async def test_unknown_ids_are_404(
    signed_in_client: SignedInClient, unknown: str, code: str
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    params = {"plan_id": plan["id"], "workout_id": "day-a", unknown: str(uuid4())}

    response = await http.get(BOARD, params=params)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == code


async def test_signed_out_is_401(api: httpx2.AsyncClient) -> None:
    response = await api.get(BOARD)

    assert response.status_code == 401


async def test_query_count_does_not_grow_with_the_lifts(
    signed_in_client: SignedInClient, sample_dataset: list[dict[str, Any]]
) -> None:
    slugs = [record["id"].lower() for record in sample_dataset][:30]
    assert len(slugs) == 30
    counts = []
    for email, lifts in [("few@example.org", 3), ("many@example.org", 30)]:
        http = await signed_in_client(email)
        document = plan_document()
        document["workouts"][0]["sections"][0]["items"] = [
            {"type": "exercise", "id": f"i{n}", "exercise": slug, "sets": [reps_set(f"s{n}", 6, 8)]}
            for n, slug in enumerate(slugs[:lifts])
        ]
        plan = await create_plan(http, document)
        for day, kg in enumerate(["20", "40"]):
            session = session_payload(plan, started_at=MONDAY + timedelta(days=day))
            sets = [
                set_payload(session["id"], item_id=f"i{n}", slug=slug, kg=kg, started_at=MONDAY)
                for n, slug in enumerate(slugs[:lifts])
            ]
            assert (await sync(http, [session], sets))["rejected"] == []

        with counted_queries() as statements:
            board = await _board(http, plan)
        assert board["plates_total"] > 0
        counts.append(len(statements))

    assert counts[0] == counts[1]
