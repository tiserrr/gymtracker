"""Which lifts are held (spec §5.3): a pure function of a plan, the working sets and the day."""

from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import uuid4

from gymtracker.plans.document import PlanDocument
from gymtracker.progress.bests import LoggedFact, SetFact
from gymtracker.progress.held import held_lifts
from workouts_support import PLANK, ROW, SQUAT, plan_document

TODAY = date(2026, 12, 10)

# One session: the (slug, pain) of each of its sets.
Session = list[tuple[str, int | None]]


def facts_of(*sessions: Session) -> list[LoggedFact]:
    """Working sets of sessions a day apart, oldest first."""
    facts = []
    numbers: dict[str, set[int]] = {}  # per lift: the sessions it was in
    for number, sets in enumerate(sessions):
        session_id = uuid4()
        day = date(2026, 12, 1) + timedelta(days=number)
        at = datetime(day.year, day.month, day.day, 12, tzinfo=UTC)
        for index, (slug, pain) in enumerate(sets):
            seen = numbers.setdefault(slug, set())
            seen.add(number)
            fact = SetFact(
                id=f"{number}-{index}",
                session=len(seen) - 1,
                slug=slug,
                side=None,
                kg=None,
                reps=8,
                seconds=None,
                meters=None,
            )
            facts.append(LoggedFact(fact, session_id, day, "item", index, at, None, at, pain))
    return facts


def document(**overrides: Any) -> PlanDocument:
    """Squat on days A and B, row on days A and C, plank on B; every limit is the default 4."""
    return PlanDocument.model_validate(plan_document(**overrides))


def with_limit(item_id: str, limit: int) -> PlanDocument:
    raw = plan_document()
    for workout in raw["workouts"]:
        for item in workout["sections"][0]["items"]:
            if item["id"] == item_id:
                item["progression"] = {"hold_if_pain_at_least": limit}
    return PlanDocument.model_validate(raw)


def test_pain_at_the_limit_holds_and_one_below_does_not() -> None:
    facts = facts_of([(SQUAT, 4), (ROW, 3)])

    assert held_lifts(document(), facts, TODAY) == {SQUAT: "pain"}


def test_the_highest_pain_of_the_last_session_counts() -> None:
    assert held_lifts(document(), facts_of([(SQUAT, 1), (SQUAT, 6), (SQUAT, None)]), TODAY) == {
        SQUAT: "pain"
    }


def test_pain_of_an_earlier_session_is_forgotten() -> None:
    facts = facts_of([(SQUAT, 9)], [(SQUAT, 0)])

    assert held_lifts(document(), facts, TODAY) == {}


def test_each_lift_has_its_own_last_session() -> None:
    """The row was not in the last workout: its own last session had pain."""
    facts = facts_of([(ROW, 5)], [(SQUAT, 0)])

    assert held_lifts(document(), facts, TODAY) == {ROW: "pain"}


def test_sets_without_pain_hold_nothing() -> None:
    """Without health consent no pain is stored."""
    assert held_lifts(with_limit("a-squat", 0), facts_of([(SQUAT, None)]), TODAY) == {}


def test_the_limit_is_the_items() -> None:
    facts = facts_of([(ROW, 2)])

    assert held_lifts(with_limit("c-row", 2), facts, TODAY) == {ROW: "pain"}
    assert held_lifts(with_limit("c-row", 3), facts, TODAY) == {}


def test_a_lift_in_two_workouts_is_held_if_either_item_would_hold_it() -> None:
    facts = facts_of([(SQUAT, 5)])

    assert held_lifts(with_limit("a-squat", 8), facts, TODAY) == {SQUAT: "pain"}  # day B holds
    assert held_lifts(with_limit("b-squat", 8), facts, TODAY) == {SQUAT: "pain"}  # day A holds


def test_a_superset_member_holds_with_the_default_limit() -> None:
    target = {"kind": "reps", "min": 8, "max": 10}
    raw = plan_document()
    raw["workouts"][0]["sections"][0]["items"] = [
        {
            "type": "group",
            "id": "g",
            "kind": "superset",
            "rounds": 3,
            "rest_after_round_s": 60,
            "members": [
                {"id": "g-1", "exercise": "curl", "target": target},
                {"id": "g-2", "exercise": "dip", "target": target},
            ],
        }
    ]
    facts = facts_of([("curl", 4), ("dip", 3)])

    assert held_lifts(PlanDocument.model_validate(raw), facts, TODAY) == {"curl": "pain"}


def test_a_lighter_week_holds_every_lift_and_the_week_after_none() -> None:
    """Week 2 from 30 November is 7 to 13 December."""
    doc = document(started_on="2026-11-30", deload={"every_weeks": 2})
    facts = facts_of([(SQUAT, 9), (ROW, None), ("not_in_the_plan", None)])

    held = held_lifts(doc, facts, TODAY)

    assert held == {SQUAT: "deload", ROW: "deload", "not_in_the_plan": "deload"}
    assert held_lifts(doc, facts, date(2026, 12, 14)) == {SQUAT: "pain"}


def test_without_a_plan_nothing_is_held() -> None:
    assert held_lifts(None, facts_of([(SQUAT, 9)]), TODAY) == {}


def test_a_lift_the_plan_does_not_have_is_not_held_for_pain() -> None:
    facts = facts_of([("not_in_the_plan", 9), (PLANK, 9)])

    assert held_lifts(document(), facts, TODAY) == {PLANK: "pain"}


def test_a_lift_never_done_is_not_listed() -> None:
    doc = document(started_on="2026-11-30", deload={"every_weeks": 2})

    assert held_lifts(doc, [], TODAY) == {}
