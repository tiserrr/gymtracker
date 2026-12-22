"""Plates, goals and milestones, run against the shared cases in fixtures/plate-cases.json."""

import json
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st

from gymtracker.progress.bests import SetFact, marks
from gymtracker.progress.plates import (
    Family,
    Units,
    in_units,
    ladder,
    lifted,
    milestone_goal,
    milestones_won,
    weight_goal,
    won,
)

ALL = json.loads((Path(__file__).parents[3] / "fixtures" / "plate-cases.json").read_text("utf-8"))
WEIGHT_CASES = ALL["weight"]
MILESTONE_CASES = ALL["milestones"]
LIFTED_CASES = ALL["lifted"]


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _decimals(values: list[str]) -> list[Decimal]:
    return [Decimal(value) for value in values]


def _facts(sessions: list[list[dict[str, Any]]]) -> list[SetFact]:
    return [
        SetFact(
            id=f"{number}-{index}",
            session=number,
            slug="lift",
            side=row["side"],
            kg=_decimal(row["kg"]),
            reps=row["reps"],
            seconds=None,
            meters=None,
        )
        for number, rows in enumerate(sessions)
        for index, row in enumerate(rows)
    ]


@pytest.mark.parametrize("case", WEIGHT_CASES, ids=[case["name"] for case in WEIGHT_CASES])
def test_weight_cases(case: dict[str, Any]) -> None:
    m = marks(_facts(case["sessions"]))
    units: Units = case["units"]
    start = None if m.start_kg is None else in_units(m.start_kg, units)
    best = None if m.best_kg is None else in_units(m.best_kg, units)
    assert start == _decimal(case["start"])
    assert best == _decimal(case["best"])
    if start is not None and best is not None:
        assert won(start, best, case["equipment"], units) == _decimals(case["won"])
    goal = weight_goal(m, case["equipment"], units)
    if case["next"] is None:
        assert goal is None
        assert case["to_go"] is None
        return
    assert goal is not None
    assert (goal.family, goal.next, goal.base) == (
        "weight",
        Decimal(case["next"]),
        Decimal(case["base"]),
    )
    assert goal.now == best
    assert goal.to_go == goal.next - goal.now
    assert goal.to_go == Decimal(case["to_go"])
    assert goal.fraction == float(Decimal(case["fraction"]))


@pytest.mark.parametrize("case", MILESTONE_CASES, ids=[case["name"] for case in MILESTONE_CASES])
def test_milestone_cases(case: dict[str, Any]) -> None:
    family: Family = case["family"]
    value = Decimal(case["value"])
    assert milestones_won(family, value) == _decimals(case["won"])
    goal = milestone_goal(family, value)
    assert (goal.family, goal.next, goal.now) == (family, Decimal(case["next"]), value)
    assert goal.fraction == float(Decimal(case["fraction"]))
    assert goal.to_go == goal.next - value
    assert goal.to_go == Decimal(case["to_go"])


def test_milestones_have_no_weight_family() -> None:
    with pytest.raises(ValueError, match="weight"):
        milestones_won("weight", Decimal(1))
    with pytest.raises(ValueError, match="weight"):
        milestone_goal("weight", Decimal(1))


@pytest.mark.parametrize(
    "equipment", ["body only", "bands", "foam roll", "medicine ball", "exercise ball", " Bands "]
)
def test_no_plates_for_bodyweight_equipment(equipment: str) -> None:
    assert ladder(equipment, "kg") is None
    assert ladder(equipment, "lb") is None
    assert won(Decimal(10), Decimal(50), equipment, "kg") == []


@pytest.mark.parametrize(
    ("equipment", "units", "value", "expected"),
    [
        ("Barbell", "kg", "0", "10"),
        ("barbell", "kg", "10", "20"),
        ("unheard of", "lb", "139.9", "140"),
        ("dumbbell", "kg", "9.9", "10"),
        ("dumbbell", "kg", "10", "15"),
        ("kettlebell", "kg", "7", "8"),
        ("dumbbell", "lb", "24.9", "25"),
        ("dumbbell", "lb", "25", "35"),
        ("dumbbell", "lb", "35", "45"),
    ],
)
def test_the_next_plate_is_the_first_one_above(
    equipment: str, units: Units, value: str, expected: str
) -> None:
    next_plate = ladder(equipment, units)
    assert next_plate is not None
    assert next_plate(Decimal(value)) == Decimal(expected)


def test_in_units_rounds_as_the_app_shows_it() -> None:
    assert in_units(Decimal("61.2344"), "kg") == Decimal("61.234")
    assert in_units(Decimal("100"), "lb") == Decimal("220.5")
    assert in_units(Decimal("61.235"), "lb") == Decimal("135.0")


@pytest.mark.parametrize("case", LIFTED_CASES, ids=[case["name"] for case in LIFTED_CASES])
def test_lifted_cases(case: dict[str, Any]) -> None:
    assert lifted(Decimal(case["volume_kg"]), case["units"]) == Decimal(case["value"])


def test_lifted_is_tonnes_or_tons_of_2000_lb() -> None:
    assert lifted(Decimal("163000"), "kg") == Decimal("163")
    assert lifted(Decimal("1234.5678"), "kg") == Decimal("1.235")
    assert lifted(Decimal("907.18474"), "lb") == Decimal("1")  # 2000 lb
    assert lifted(Decimal(0), "lb") == Decimal("0")


# ---- properties ------------------------------------------------------------

EQUIPMENT = ["barbell", "dumbbell", "kettlebell", "machine", "cable", "e-z curl bar", "other"]
weights = st.integers(1, 5000).map(lambda n: Decimal(n) / 20)  # 0.05 to 250 kg


@given(
    equipment=st.sampled_from(EQUIPMENT),
    units=st.sampled_from(["kg", "lb"]),
    start=weights,
    gain=st.integers(0, 4000).map(lambda n: Decimal(n) / 20),
)
def test_won_is_sorted_above_the_start_and_the_goal_is_below_one(
    equipment: str, units: Units, start: Decimal, gain: Decimal
) -> None:
    best = start + gain
    plates = won(start, best, equipment, units)
    assert plates == sorted(set(plates))
    assert all(start < plate <= best for plate in plates)
    next_plate = ladder(equipment, units)
    assert next_plate is not None
    assert next_plate(best) > best


@st.composite
def _sessions(draw: st.DrawFn) -> list[list[SetFact]]:
    count = draw(st.integers(1, 6))
    return [
        [
            SetFact(
                id=f"{number}-{index}",
                session=number,
                slug="lift",
                side=draw(st.sampled_from([None, None, "left", "right"])),
                kg=draw(st.none() | weights),
                reps=draw(st.none() | st.integers(0, 12)),
                seconds=None,
                meters=None,
            )
            for index in range(draw(st.integers(1, 3)))
        ]
        for number in range(count)
    ]


@given(
    sessions=_sessions(),
    equipment=st.sampled_from(EQUIPMENT),
    units=st.sampled_from(["kg", "lb"]),
)
def test_a_new_last_session_never_removes_a_plate(
    sessions: list[list[SetFact]], equipment: str, units: Units
) -> None:
    def plates_after(done: list[list[SetFact]]) -> list[Decimal]:
        m = marks([fact for session in done for fact in session])
        if m.start_kg is None or m.best_kg is None:
            return []
        return won(in_units(m.start_kg, units), in_units(m.best_kg, units), equipment, units)

    *earlier, _ = sessions
    before = plates_after(earlier)
    assert set(before) <= set(plates_after(sessions))
    goal = weight_goal(marks([fact for session in sessions for fact in session]), equipment, units)
    assert goal is None or 0 <= goal.fraction < 1


@given(
    family=st.sampled_from(["workouts", "lifted"]),
    value=st.integers(0, 2_000_000).map(lambda n: Decimal(n) / 1000),
)
def test_milestone_fraction_is_below_one(family: Family, value: Decimal) -> None:
    goal = milestone_goal(family, value)
    assert 0 <= goal.fraction < 1
    assert milestones_won(family, value) == sorted(milestones_won(family, value))
    assert all(plate <= value for plate in milestones_won(family, value))
    assert goal.next > value
