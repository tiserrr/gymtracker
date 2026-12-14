"""The plan document model: the reference plan must be stored and round-tripped without loss."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from gymtracker.plans.document import (
    ExerciseItem,
    GroupItem,
    IntervalTarget,
    PlanDocument,
    TimeTarget,
    plan_document_json_schema,
)

REFERENCE_PLAN = Path(__file__).parents[2] / "fixtures" / "reference-plan.json"


@pytest.fixture
def reference_text() -> str:
    return REFERENCE_PLAN.read_text("utf-8")


def minimal_plan(**overrides: Any) -> dict[str, Any]:
    """A small valid plan as plain JSON, for tests that break one rule at a time."""
    plan: dict[str, Any] = {
        "name": "Tiny",
        "notes": "",
        "schedule": "weekdays",
        "started_on": None,
        "deload": None,
        "ramp_up": [],
        "substitutions": [],
        "workouts": [
            {
                "id": "w1",
                "name": "A",
                "weekday": 0,
                "notes": "",
                "sections": [
                    {
                        "id": "s1",
                        "name": None,
                        "items": [
                            {
                                "type": "exercise",
                                "id": "i1",
                                "exercise": "barbell_squat",
                                "sets": [
                                    {
                                        "id": "set1",
                                        "target": {"kind": "reps", "min": 6, "max": 8},
                                        "weight_kg": "60",
                                        "rest_s": 120,
                                        "side": None,
                                    }
                                ],
                            }
                        ],
                    }
                ],
            }
        ],
    }
    plan.update(overrides)
    return plan


def all_items(doc: PlanDocument) -> list[Any]:
    return [i for w in doc.workouts for s in w.sections for i in s.items]


def all_sets(doc: PlanDocument) -> list[Any]:
    return [s for i in all_items(doc) if isinstance(i, ExerciseItem) for s in i.sets]


def test_reference_plan_round_trips(reference_text: str) -> None:
    doc = PlanDocument.model_validate_json(reference_text)
    dumped = doc.model_dump_json()
    assert PlanDocument.model_validate_json(dumped) == doc
    assert json.loads(dumped) == json.loads(reference_text)


def test_reference_plan_covers_every_feature(reference_text: str) -> None:
    doc = PlanDocument.model_validate_json(reference_text)
    items = all_items(doc)
    exercises = [i for i in items if isinstance(i, ExerciseItem)]
    groups = [i for i in items if isinstance(i, GroupItem)]

    assert doc.schedule == "weekdays"
    assert [w.weekday for w in doc.workouts] == [0, 2, 4]
    assert "Stop" in doc.notes and "rest day" in doc.notes.lower()
    assert {s.name for w in doc.workouts for s in w.sections} >= {
        "Warm-up",
        "Main",
        "Accessory",
        "Finisher",
    }
    warmup = next(s for s in doc.workouts[0].sections if s.name == "Warm-up")
    assert len(warmup.items) == 6
    assert any(isinstance(t, TimeTarget) for t in (s.target for s in all_sets(doc)))

    assert sum(g.kind == "superset" for g in groups) >= 3  # two plain, one on the cable machine
    assert any(
        s.target.kind == "reps" and (s.target.min, s.target.max) == (6, 8) for s in all_sets(doc)
    )
    assert any(
        s.target.kind == "reps" and (s.target.min, s.target.max) == (12, 15) for s in all_sets(doc)
    )
    assert any(
        s.target.kind == "time"
        and (s.target.min_s, s.target.max_s) == (30, 40)
        and s.side == "each"
        for s in all_sets(doc)
    )
    assert any(i.tempo == "3-2-3" and i.seconds_per_rep == 8 for i in exercises)

    one_sided = next(i for i in exercises if any(s.side == "right" for s in i.sets))
    assert one_sided.start_side == "right"
    assert [s.side for s in one_sided.sets].count("each") == 3

    assert any(isinstance(s.target, IntervalTarget) for s in all_sets(doc))
    intervals = next(s.target for s in all_sets(doc) if isinstance(s.target, IntervalTarget))
    assert (intervals.rounds, intervals.work_s, intervals.easy_s) == (6, 20, 40)
    assert any(
        s.target.kind == "distance" and s.target.meters == 250 and s.rest_s == 60
        for s in all_sets(doc)
    )
    assert any(i.protects for i in exercises)
    assert len(doc.substitutions) >= 4 and all(s.reason for s in doc.substitutions)
    assert [r.percent for r in doc.ramp_up] == [50, 65, 80, 100]
    assert doc.ramp_up[-1].until_week == 8
    assert doc.deload is not None and doc.deload.every_weeks == 7
    assert all(i.progression.hold_if_pain_at_least == 4 for i in exercises)


def test_unnamed_section_and_rotation_are_allowed() -> None:
    raw = minimal_plan(schedule="rotation")
    raw["workouts"][0]["weekday"] = None
    doc = PlanDocument.model_validate(raw)
    assert doc.workouts[0].sections[0].name is None


async def test_reference_plan_slugs_exist(
    reference_text: str, owner_engine: AsyncEngine, seeded_library: None
) -> None:
    doc = PlanDocument.model_validate_json(reference_text)
    wanted = {i.exercise for i in all_items(doc) if isinstance(i, ExerciseItem)}
    for group in (i for i in all_items(doc) if isinstance(i, GroupItem)):
        wanted |= {m.exercise for m in group.members}
    wanted |= {s.use for s in doc.substitutions}
    async with owner_engine.connect() as conn:
        rows = await conn.execute(text("SELECT slug FROM exercises"))
        known = {row[0] for row in rows}
    assert wanted - known == set()


def test_duplicate_ids_rejected() -> None:
    raw = minimal_plan()
    raw["workouts"][0]["sections"][0]["id"] = "w1"  # same id as the workout
    with pytest.raises(ValidationError, match="Duplicate id"):
        PlanDocument.model_validate(raw)


def test_duplicate_set_id_rejected() -> None:
    raw = minimal_plan()
    raw["workouts"][0]["sections"][0]["items"][0]["sets"][0]["id"] = "i1"  # same as its item
    with pytest.raises(ValidationError, match="Duplicate id: i1"):
        PlanDocument.model_validate(raw)


def test_duplicate_group_member_id_rejected() -> None:
    raw = minimal_plan()
    target = {"kind": "reps", "min": 8, "max": 10}
    raw["workouts"][0]["sections"][0]["items"].append(
        {
            "type": "group",
            "id": "g1",
            "kind": "superset",
            "rounds": 3,
            "rest_after_round_s": 90,
            "members": [
                {"id": "m1", "exercise": "plank", "target": target},
                {"id": "set1", "exercise": "plank", "target": target},  # a set's id
            ],
        }
    )
    with pytest.raises(ValidationError, match="Duplicate id: set1"):
        PlanDocument.model_validate(raw)


def test_plan_id_is_reserved() -> None:
    raw = minimal_plan()
    raw["workouts"][0]["sections"][0]["id"] = "plan"
    with pytest.raises(ValidationError, match="reserved"):
        PlanDocument.model_validate(raw)


def test_min_greater_than_max_rejected() -> None:
    raw = minimal_plan()
    raw["workouts"][0]["sections"][0]["items"][0]["sets"][0]["target"] = {
        "kind": "reps",
        "min": 9,
        "max": 8,
    }
    with pytest.raises(ValidationError, match="min must not be greater than max"):
        PlanDocument.model_validate(raw)
    raw["workouts"][0]["sections"][0]["items"][0]["sets"][0]["target"] = {
        "kind": "time",
        "min_s": 40,
        "max_s": 30,
    }
    with pytest.raises(ValidationError, match="min_s must not be greater than max_s"):
        PlanDocument.model_validate(raw)


def test_unknown_field_rejected() -> None:
    raw = minimal_plan()
    raw["workouts"][0]["sections"][0]["items"][0]["colour"] = "red"
    with pytest.raises(ValidationError, match="colour"):
        PlanDocument.model_validate(raw)


def test_weekday_unique_only_for_weekday_schedule() -> None:
    raw = minimal_plan()
    second = json.loads(json.dumps(raw["workouts"][0]))
    second["id"], second["sections"][0]["id"] = "w2", "s2"
    second["sections"][0]["items"][0]["id"] = "i2"
    second["sections"][0]["items"][0]["sets"][0]["id"] = "set2"
    raw["workouts"].append(second)
    with pytest.raises(ValidationError, match="weekday"):
        PlanDocument.model_validate(raw)
    raw["schedule"] = "rotation"
    PlanDocument.model_validate(raw)


def test_group_needs_two_to_eight_members() -> None:
    def group(n: int) -> dict[str, Any]:
        member = {"target": {"kind": "reps", "min": 8, "max": 10}, "weight_kg": None, "side": None}
        return {
            "type": "group",
            "id": "g",
            "kind": "superset",
            "rounds": 3,
            "rest_after_round_s": 90,
            "members": [{"id": f"m{k}", "exercise": "plank", **member} for k in range(n)],
        }

    for n, ok in [(1, False), (2, True), (8, True), (9, False)]:
        raw = minimal_plan()
        raw["workouts"][0]["sections"][0]["items"] = [group(n)]
        if ok:
            PlanDocument.model_validate(raw)
        else:
            with pytest.raises(ValidationError):
                PlanDocument.model_validate(raw)


def test_weights_serialise_as_strings() -> None:
    doc = PlanDocument.model_validate(minimal_plan())
    dumped = json.loads(doc.model_dump_json())
    assert dumped["workouts"][0]["sections"][0]["items"][0]["sets"][0]["weight_kg"] == "60"


def test_json_schema_is_exported() -> None:
    schema = plan_document_json_schema()
    assert schema["title"] == "PlanDocument"
    assert "workouts" in schema["properties"]
