# ruff: noqa: RUF001 (the dashes and multiplication signs of the app)
"""What a change did, line by line: one test per kind of line, every operation, every field."""

import json
from pathlib import Path
from typing import Any, get_args

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from gymtracker.plans.describe import (
    MOST_LINES,
    TEMPLATES,
    ChangeKey,
    ChangeLine,
    describe,
    render_en,
)
from gymtracker.plans.document import PlanDocument
from gymtracker.plans.ops import MODELS, Op, OpList, apply_ops, replace_document_ops
from gymtracker.plans.ops import _updatable_fields as updatable_fields
from test_plan_ops import REFERENCE, an_op
from workouts_support import reps_set

EN_JSON = Path(__file__).parents[2] / "frontend" / "src" / "i18n" / "en.json"

NAMES = {
    "squat": "Squat",
    "row": "Row",
    "plank": "Plank",
    "curl": "Curl",
    "dip": "Dip",
    "press": "Press",
}


def exercise(item_id: str, slug: str, sets: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    return {"type": "exercise", "id": item_id, "exercise": slug, "sets": sets, **extra}


def member(member_id: str, slug: str, **extra: Any) -> dict[str, Any]:
    target = {"kind": "reps", "min": 10, "max": 10}
    return {"id": member_id, "exercise": slug, "target": target, **extra}


def same_as(set_: dict[str, Any]) -> dict[str, Any]:
    """What a member of a superset has of a set."""
    return {key: set_[key] for key in ("target", "weight_kg")}


def group(group_id: str, *members: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "type": "group",
        "id": group_id,
        "kind": "superset",
        "rounds": 3,
        "rest_after_round_s": 60,
        "members": list(members),
        **extra,
    }


HOLD = {"kind": "time", "min_s": 30, "max_s": 40}
PLAN = PlanDocument.model_validate(
    {
        "name": "Base",
        "schedule": "weekdays",
        "workouts": [
            {
                "id": "a",
                "name": "Day A",
                "weekday": 0,
                "sections": [
                    {
                        "id": "main",
                        "name": "Main",
                        "items": [
                            exercise("sq", "squat", [reps_set(f"s{n}", 6, 8, "60") for n in "123"]),
                            exercise("rw", "row", [reps_set("r1", 10, 12, "20")]),
                            exercise("pl", "plank", [{"id": "p1", "target": HOLD}]),
                        ],
                    },
                    {"id": "end", "name": "End", "items": []},
                ],
            },
            {
                "id": "b",
                "name": "Day B",
                "weekday": 2,
                "sections": [
                    {
                        "id": "b-main",
                        "items": [group("gr", member("m1", "curl"), member("m2", "dip"))],
                    }
                ],
            },
        ],
    }
)


def update(entity: str, **fields: Any) -> dict[str, Any]:
    return {"op": "update", "id": entity, "fields": fields}


def insert(parent: str, index: int, entity: dict[str, Any]) -> dict[str, Any]:
    return {"op": "insert", "parent_id": parent, "index": index, "entity": entity}


def delete(entity: str) -> dict[str, Any]:
    return {"op": "delete", "id": entity}


def move(entity: str, parent: str, index: int) -> dict[str, Any]:
    return {"op": "move", "id": entity, "parent_id": parent, "index": index}


def parsed(ops: list[dict[str, Any]]) -> list[Op]:
    return OpList.validate_python(ops)


def lines(ops: list[dict[str, Any]], before: PlanDocument = PLAN) -> list[ChangeLine]:
    moved = {op["id"] for op in ops if op["op"] == "move"}
    return describe(before, apply_ops(before, parsed(ops)).doc, moved)


def said(ops: list[dict[str, Any]], before: PlanDocument = PLAN) -> list[str]:
    return [render_en(line, NAMES) for line in lines(ops, before)]


def tens(prefix: str) -> list[dict[str, Any]]:
    """Three sets like the rounds of the superset."""
    return [reps_set(f"{prefix}-{n}", 10, 10) for n in range(3)]


WARM = {"enabled": True, "sets": [{"percent": 40, "reps": 10}]}
SETS = ("s1", "s2", "s3")
# One change for every kind of line, and what it says. Those that never come alone have tests of
# their own.
NOT_ALONE = {"more", "sets_added", "weight_kept"}
CASES: dict[str, tuple[list[dict[str, Any]], str]] = {
    "plan_renamed": ([update("plan", name="Next")], "Plan renamed from Base to Next"),
    "plan_notes": ([update("plan", notes="Rest well")], "Plan notes changed"),
    "plan_settings": ([update("plan", deload={"every_weeks": 6})], "Plan settings changed"),
    "substitutions": (
        [update("plan", substitutions=[{"avoid": "dip", "use": "press", "reason": ""}])],
        "Substitutions changed",
    ),
    "workout_added": ([insert("plan", 2, {"id": "c", "name": "Day C"})], "Day C: Workout added"),
    "workout_removed": ([delete("b")], "Day B: Workout removed"),
    "workout_renamed": ([update("a", name="Legs")], "Legs: Renamed from Day A"),
    "workout_day": ([update("a", weekday=4)], "Day A: Moved from Monday to Friday"),
    "workout_order": ([move("b", "plan", 0)], "Day B: Moved to another place in the plan"),
    "workout_notes": ([update("a", notes="Slowly")], "Day A: Notes changed"),
    "sections": ([update("main", name="Heavy")], "Day A: Sections changed"),
    "exercise_added": (
        [insert("main", 0, exercise("new", "press", []))],
        "Day A: Press added",
    ),
    "exercise_removed": ([delete("rw")], "Day A: Row removed"),
    "exercise_swapped": (
        [update("sq", exercise="press"), *(update(s, weight_kg=None) for s in SETS)],
        "Day A: Squat swapped for Press",
    ),
    "exercise_moved": ([move("rw", "main", 2)], "Day A: Row moved"),
    "exercise_moved_here": ([move("rw", "b-main", 1)], "Day B: Row moved here from Day A"),
    "group_added": (
        [insert("main", 0, group("g2", member("n1", "curl"), member("n2", "press")))],
        "Day A: Curl + Press added as a superset",
    ),
    "group_removed": ([delete("gr")], "Day B: Curl + Dip removed"),
    "group_made": (
        [
            insert(
                "main",
                0,
                group(
                    "g2",
                    member("n1", "squat", **same_as(reps_set("", 6, 8, "60"))),
                    member("n2", "row", **same_as(reps_set("", 10, 12, "20"))),
                ),
            ),
            delete("sq"),
            delete("rw"),
        ],
        "Day A: Squat + Row made a superset",
    ),
    "group_split": (
        [
            insert("b-main", 0, exercise("c1", "curl", tens("c"))),
            insert("b-main", 1, exercise("d1", "dip", tens("d"))),
            delete("gr"),
        ],
        "Day B: Curl + Dip: superset split",
    ),
    "group_kind": ([update("gr", kind="circuit")], "Day B: Curl + Dip is now a circuit"),
    "sets": ([delete("s3")], "Day A: Squat: sets from 3 to 2"),
    "reps": (
        [update(s, target={"kind": "reps", "min": 5, "max": 5}) for s in SETS],
        "Day A: Squat: reps from 6–8 to 5",
    ),
    "target": (
        [update("p1", target={"kind": "distance", "meters": 250})],
        "Day A: Plank: target from 30–40 s to 250 m",
    ),
    "weight": (
        [update(s, weight_kg="62.5") for s in SETS],
        "Day A: Squat: weight from 60 kg to 62.5 kg",
    ),
    "rest": ([update(s, rest_s=185) for s in SETS], "Day A: Squat: rest from 2:00 to 3:05"),
    "side": ([update("r1", side="each")], "Day A: Row: sides changed"),
    "rounds": ([update("gr", rounds=4)], "Day B: Curl + Dip: rounds from 3 to 4"),
    "warmup_on": ([update("sq", warmup=WARM)], "Day A: Squat: warm-up on"),
    "warmup_off": ([update("sq", warmup={**WARM, "enabled": False})], "Day A: Squat: warm-up off"),
    "warmup": (
        [update("sq", warmup={"enabled": True, "sets": []})],
        "Day A: Squat: warm-up changed",
    ),
    "progression": (
        [update("sq", progression={"kind": "none"})],
        "Day A: Squat: progression changed",
    ),
    "cues": ([update("sq", cues="Knees out")], "Day A: Squat: cues changed"),
    "notes": ([update("sq", notes="Left rack")], "Day A: Squat: notes changed"),
    "exercise_other": ([update("sq", tempo="3-1-1")], "Day A: Squat: other details changed"),
    "other": ([insert("a", 0, {"id": "empty"})], "Other details changed"),
}
WARMED = apply_ops(PLAN, parsed([update("sq", warmup=WARM)])).doc
THREE_ROWS = apply_ops(
    PLAN, parsed([insert("rw", 0, reps_set(f"r{n}", 10, 12, "20")) for n in (2, 3)])
).doc
BEFORE = {"warmup_off": WARMED, "warmup": WARMED, "group_made": THREE_ROWS}


@pytest.mark.parametrize("key", CASES)
def test_each_kind_of_line(key: str) -> None:
    ops, words = CASES[key]

    [line] = lines(ops, BEFORE.get(key, PLAN))

    assert (line.key, render_en(line, NAMES)) == (key, words)


def test_every_kind_of_line_and_every_operation_has_a_case() -> None:
    assert set(CASES) | NOT_ALONE == set(get_args(ChangeKey))
    used = {op["op"] for ops, _ in CASES.values() for op in ops}
    kinds = {kind.model_fields["op"].default for kind in get_args(get_args(Op)[0])}
    assert used == kinds


# A new value for every field an operation can change. A new field fails until it is here.
NEW_VALUES: dict[tuple[str, str], Any] = {
    ("plan", "name"): "Next",
    ("plan", "notes"): "x",
    ("plan", "schedule"): "rotation",
    ("plan", "started_on"): "2026-12-07",
    ("plan", "deload"): {"every_weeks": 6},
    ("plan", "ramp_up"): [{"until_week": 2, "percent": 80}],
    ("plan", "substitutions"): [{"avoid": "dip", "use": "press", "reason": ""}],
    ("workout", "name"): "Next",
    ("workout", "weekday"): None,
    ("workout", "notes"): "x",
    ("section", "name"): "Next",
    ("exercise", "exercise"): "press",
    ("exercise", "warmup"): WARM,
    ("exercise", "progression"): {"kind": "none"},
    ("exercise", "seconds_per_rep"): 5,
    ("exercise", "tempo"): "3-1-1",
    ("exercise", "start_side"): "left",
    ("exercise", "cues"): "x",
    ("exercise", "notes"): "x",
    ("exercise", "protects"): ["shoulder"],
    ("group", "kind"): "circuit",
    ("group", "rounds"): 4,
    ("group", "rest_after_round_s"): 90,
    ("set", "target"): HOLD,
    ("set", "weight_kg"): "70",
    ("set", "rest_s"): 30,
    ("set", "side"): "each",
    ("member", "exercise"): "press",
    ("member", "target"): HOLD,
    ("member", "weight_kg"): "12",
    ("member", "side"): "each",
    ("member", "cues"): "x",
}
ONE_OF = {
    "plan": "plan",
    "workout": "a",
    "section": "main",
    "exercise": "sq",
    "group": "gr",
    "set": "s1",
    "member": "m1",
}
CHANGEABLE = [(kind, field) for kind in MODELS for field in sorted(updatable_fields(kind))]


@pytest.mark.parametrize(("kind", "field"), CHANGEABLE)
def test_every_field_that_can_change_has_a_line(kind: str, field: str) -> None:
    line, *more = lines([update(ONE_OF[kind], **{field: NEW_VALUES[kind, field]})])

    assert line.key != "other"
    kept = ["weight_kept"] if (kind, field) == ("exercise", "exercise") else []
    assert [other.key for other in more] == kept
    slugs = {"exercise": "squat", "set": "squat", "member": "curl"}
    if kind in slugs:
        assert slugs[kind] in line.exercises
    if kind == "group":
        assert line.exercises == ["curl", "dip"]
    assert line.workout == {"plan": None, "group": "Day B", "member": "Day B"}.get(
        kind, "Next" if (kind, field) == ("workout", "name") else "Day A"
    )


# --- What is said together, and what is left out -----------------------------------------------


def test_only_some_sets_are_named() -> None:
    assert said([update("s2", rest_s=60)]) == ["Day A: Squat: rest from 2:00 to 1:00 (set 2)"]
    assert said([update("s2", weight_kg="65"), update("s3", weight_kg="70")]) == [
        "Day A: Squat: weight from 60 kg to 65 kg, 70 kg (sets 2, 3)"
    ]


def test_a_weight_that_comes_or_goes() -> None:
    assert said([update("r1", weight_kg=None)]) == ["Day A: Row: weight from 20 kg to none"]
    assert said([update("m1", weight_kg="12")]) == ["Day B: Curl: weight from none to 12 kg"]


def test_a_swap_with_a_new_weight_says_both() -> None:
    assert said([update("rw", exercise="press"), update("r1", weight_kg="30")]) == [
        "Day A: Row swapped for Press",
        "Day A: Press: weight from 20 kg to 30 kg",
    ]


def test_a_swap_that_keeps_the_weight_of_the_old_lift_says_so() -> None:
    assert said([update("sq", exercise="press")]) == [
        "Day A: Squat swapped for Press",
        "Day A: Press: still has the weight planned before, 60 kg",
    ]


def test_a_new_set_that_is_not_like_the_last_one() -> None:
    assert said([insert("sq", 3, reps_set("s4", 1, 1, "200"))]) == [
        "Day A: Squat: sets from 3 to 4",
        "Day A: Squat: added 1 reps, weight 200 kg (set 4)",
    ]
    assert said([insert("sq", 3, reps_set("s4", 6, 8, "60"))]) == ["Day A: Squat: sets from 3 to 4"]


def test_a_superset_with_another_load_than_its_exercises_had() -> None:
    heavy = member("n1", "squat", weight_kg="140")
    row = member("n2", "row", **same_as(reps_set("", 10, 12, "20")))
    ops = [insert("main", 0, group("g2", heavy, row, rounds=9)), delete("sq"), delete("rw")]
    assert said(ops) == [
        "Day A: Squat + Row made a superset",
        "Day A: Squat: sets from 3 to 9",
        "Day A: Squat: reps from 6–8 to 10",
        "Day A: Squat: weight from 60 kg to 140 kg",
        "Day A: Row: sets from 1 to 9",
    ]


def test_a_split_superset_with_another_load() -> None:
    curl = exercise("c1", "curl", [*tens("c"), reps_set("c9", 10, 10, "15")])
    ops = [insert("b-main", 0, curl), insert("b-main", 1, exercise("d1", "dip", tens("d")))]
    assert said([*ops, delete("gr")]) == [
        "Day B: Curl + Dip: superset split",
        "Day B: Curl: sets from 3 to 4",
        "Day B: Curl: weight from none to 15 kg (set 4)",
    ]


def test_an_exercise_put_in_the_place_of_itself_is_compared() -> None:
    """Agents leave ids out, so what they put back has a new one."""
    new = exercise("sq2", "squat", [reps_set(f"n{n}", 6, 8, "140") for n in range(3)])
    assert said([delete("sq"), insert("main", 0, new)]) == [
        "Day A: Squat: weight from 60 kg to 140 kg"
    ]
    pair = group("g9", member("x1", "curl", weight_kg="30"), member("x2", "dip"))
    assert said([delete("gr"), insert("b-main", 0, pair)]) == [
        "Day B: Curl: weight from none to 30 kg"
    ]


def test_a_member_of_a_superset_is_like_an_exercise() -> None:
    press = member("m3", "press")
    assert said([update("m1", exercise="press")]) == ["Day B: Curl swapped for Press"]
    assert said([insert("gr", 2, press)]) == ["Day B: Press added"]
    assert said([move("m2", "gr", 0)]) == ["Day B: Dip moved"]
    three = apply_ops(PLAN, parsed([insert("gr", 2, press)])).doc
    assert said([delete("m1")], three) == ["Day B: Curl removed"]


def test_targets_of_all_kinds() -> None:
    interval = {"kind": "intervals", "rounds": 6, "work_s": 20, "easy_s": 40}
    assert said([update("r1", target=interval)]) == [
        "Day A: Row: target from 10–12 reps to 6 × 20 s / 40 s"
    ]
    assert said([update("p1", target={"kind": "time", "min_s": 45, "max_s": 45})]) == [
        "Day A: Plank: target from 30–40 s to 45 s"
    ]


def test_sets_put_in_the_place_of_others_are_compared() -> None:
    ops = [delete("r1"), insert("rw", 0, reps_set("r9", 10, 12, "25"))]
    assert said(ops) == ["Day A: Row: weight from 20 kg to 25 kg"]


def test_sets_in_another_order() -> None:
    assert said([move("s3", "sq", 0)]) == ["Day A: Squat: other details changed"]


def test_changed_and_changed_back_says_nothing() -> None:
    assert said([update("s1", rest_s=60), update("s1", rest_s=120)]) == []


def test_putting_a_whole_plan_back_says_only_what_differs() -> None:
    changed = apply_ops(PLAN, parsed([update("a", name="Legs"), delete("rw")])).doc
    restored = apply_ops(changed, replace_document_ops(changed, PLAN)).doc

    assert [render_en(line, NAMES) for line in describe(changed, restored)] == [
        "Day A: Renamed from Legs",
        "Day A: Row added",
    ]


def test_what_goes_with_its_workout_is_not_listed() -> None:
    assert said([move("rw", "b-main", 0), delete("a")]) == [
        "Day B: Row moved here from Day A",
        "Day A: Workout removed",
    ]
    new = {"id": "c", "name": "Day C", "sections": [{"id": "c1", "items": []}]}
    assert said([insert("plan", 2, new), move("rw", "c1", 0), update("r1", rest_s=60)]) == [
        "Day C: Workout added",
        "Day C: Row moved here from Day A",
        "Day C: Row: rest from 2:00 to 1:00",
    ]


def test_neighbours_that_trade_places() -> None:
    """Only the operations tell which one was moved."""
    assert said([move("rw", "main", 2)]) == ["Day A: Row moved"]
    assert said([move("pl", "main", 1)]) == ["Day A: Plank moved"]
    after = apply_ops(PLAN, parsed([move("sq", "main", 2)])).doc
    [line] = describe(PLAN, after)  # without them, the fewest that explain it
    assert render_en(line, NAMES) == "Day A: Squat moved"


def test_to_another_section_in_the_same_order() -> None:
    assert said([move("pl", "end", 0)]) == ["Day A: Plank moved"]


def test_sections_added_and_moved() -> None:
    assert said([insert("a", 0, {"id": "x", "name": "Warm-up"})]) == ["Day A: Sections changed"]
    assert said([move("end", "a", 0)]) == ["Day A: Sections changed"]


def test_an_exercise_in_a_new_unnamed_section_is_all_there_is_to_say() -> None:
    section = {"id": "x", "name": None, "items": [exercise("new", "press", [])]}
    assert said([insert("a", 0, section)]) == ["Day A: Press added"]


def test_half_a_superset_is_not_called_made_or_split() -> None:
    pair = group("g2", member("n1", "squat"), member("n2", "press"))
    assert said([insert("main", 0, pair), delete("sq")]) == [
        "Day A: Squat + Press added as a superset",
        "Day A: Squat removed",
    ]
    assert said([insert("b-main", 0, exercise("c1", "curl", [])), delete("gr")]) == [
        "Day B: Curl added",
        "Day B: Curl + Dip removed",
    ]


def test_an_id_used_again_for_a_group() -> None:
    pair = group("rw", member("n1", "curl"), member("n2", "press"))
    assert said([delete("rw"), insert("main", 1, pair)]) == [
        "Day A: Curl + Press added as a superset",
        "Day A: Row removed",
    ]


def test_a_day_that_is_not_fixed() -> None:
    assert said([update("a", weekday=None)]) == ["Day A: Moved from Monday to no fixed day"]


def test_a_long_change_ends_with_how_many_more() -> None:
    many = [insert("main", 0, exercise(f"n{n}", "press", [])) for n in range(MOST_LINES + 4)]

    found = lines(many)

    assert len(found) == MOST_LINES
    assert render_en(found[-1], NAMES) == "And 5 more changes"
    one = render_en(ChangeLine(key="more", values={"count": 1}), NAMES)
    assert one == "And 1 more change"


def test_an_exercise_without_a_name_keeps_its_slug() -> None:
    assert said([insert("main", 0, exercise("n", "custom-1", []))]) == ["Day A: custom-1 added"]


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(st.data())
def test_whatever_changed_there_is_a_line(data: st.DataObject) -> None:
    after = REFERENCE
    for _ in range(data.draw(st.integers(1, 6))):
        try:
            after = apply_ops(after, [data.draw(an_op(after))]).doc
        except Exception:
            continue

    found = describe(REFERENCE, after)

    assert bool(found) == (after != REFERENCE)
    assert all(render_en(line, {}) for line in found)
    assert [ChangeLine.model_validate(line.model_dump(mode="json")) for line in found] == found


# --- The words of the app -------------------------------------------------------------------


def test_the_app_and_the_agents_have_words_for_every_line() -> None:
    """The app words the lines through `en.json`, agents get `render_en`. The app's are shorter:
    a line stands under the exercise's picture there."""
    in_app = json.loads(EN_JSON.read_text("utf-8"))["plan_change"]
    keys = set(get_args(ChangeKey))

    for words in (in_app, TEMPLATES):
        assert {key for key in keys if key not in words and f"{key}_other" not in words} == set()
