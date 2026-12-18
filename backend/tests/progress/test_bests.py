"""Personal bests and a lift's marks, run against the shared cases in fixtures/plate-cases.json."""

import json
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st

from gymtracker.progress.bests import Marks, SetFact, marks, personal_bests

CASES = json.loads(
    (Path(__file__).parents[3] / "fixtures" / "plate-cases.json").read_text("utf-8")
)["bests"]


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _facts(sessions: list[list[dict[str, Any]]]) -> list[SetFact]:
    return [
        SetFact(
            id=row["id"],
            session=number,
            slug="lift",
            side=row["side"],
            kg=_decimal(row["kg"]),
            reps=row["reps"],
            seconds=row["seconds"],
            meters=row["meters"],
        )
        for number, rows in enumerate(sessions)
        for row in rows
    ]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_personal_bests_cases(case: dict[str, Any]) -> None:
    assert personal_bests(_facts(case["sessions"])) == set(case["records"])


def _set(session: int, kg: str | None = None, reps: int | None = None, **more: Any) -> SetFact:
    return SetFact(
        id=f"{session}-{kg}-{reps}",
        session=session,
        slug="lift",
        side=more.get("side"),
        kg=_decimal(kg),
        reps=reps,
        seconds=more.get("seconds"),
        meters=more.get("meters"),
    )


def test_marks_of_no_sets() -> None:
    assert marks([]) == Marks(None, None, None, None, None, None, 0)
    assert marks([]).best_kg is None


def test_marks_of_a_plain_lift() -> None:
    m = marks([_set(0, "60", 5), _set(0, "62.5", 3), _set(1, "70", 5), _set(2, "65", 5)])
    assert m.start_kg == Decimal("62.5")
    assert (m.left_kg, m.right_kg, m.best_kg) == (Decimal("70"), Decimal("70"), Decimal("70"))
    assert (m.reps, m.sessions) == (5, 3)


def test_marks_start_waits_for_both_sides() -> None:
    first = marks([_set(0, "20", 8, side="right")])
    assert (first.start_kg, first.best_kg) == (None, None)
    assert first.right_kg == Decimal("20")
    second = marks([_set(0, "20", 8, side="right"), _set(1, "22", 8, side="left")])
    assert (second.start_kg, second.best_kg) == (Decimal("20"), Decimal("20"))


def test_marks_ignore_sets_that_do_not_count() -> None:
    m = marks([_set(0, "100", 0), _set(0, "0", 5), _set(0, "50", None), _set(1, "60", 5)])
    assert m.start_kg == Decimal("60")
    assert m.reps == 5


def test_marks_of_time_and_distance() -> None:
    m = marks(
        [
            _set(0, seconds=40),
            _set(1, seconds=45, meters=500),
            _set(1, seconds=0, meters=0),
            _set(2, seconds=30, meters=600),
        ]
    )
    assert (m.seconds, m.meters, m.reps, m.start_kg, m.sessions) == (45, 600, None, None, 3)


def test_marks_best_of_a_lift_without_weight_is_none() -> None:
    assert marks([_set(0, reps=12), _set(1, reps=15)]).best_kg is None


@st.composite
def _lifts(draw: st.DrawFn) -> list[SetFact]:
    """One lift over a few sessions, any of its values missing."""
    sets: list[SetFact] = []
    for session in range(draw(st.integers(1, 5))):
        for _ in range(draw(st.integers(1, 4))):
            sets.append(
                SetFact(
                    id=f"s{len(sets)}",
                    session=session,
                    slug="lift",
                    side=draw(st.sampled_from([None, None, "left", "right"])),
                    kg=draw(st.none() | st.integers(0, 400).map(lambda n: Decimal(n) / 2)),
                    reps=draw(st.none() | st.integers(0, 20)),
                    seconds=draw(st.none() | st.integers(0, 120)),
                    meters=draw(st.none() | st.integers(0, 2000)),
                )
            )
    return sets


@given(_lifts())
def test_at_most_one_record_per_session(sets: list[SetFact]) -> None:
    session_of = {s.id: s.session for s in sets}
    records = personal_bests(sets)
    sessions = [session_of[record] for record in records]
    assert len(sessions) == len(set(sessions))
    assert 0 not in sessions  # the first session of a lift sets no best
