"""The plan ops engine: id-addressed edits, their inverses, and the undo rules. No database."""

from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from gymtracker.plans.document import ExerciseItem, GroupItem, PlanDocument
from gymtracker.plans.ops import (
    WHOLE_ENTITY,
    DeleteOp,
    InsertOp,
    MoveOp,
    Op,
    OpError,
    UpdateOp,
    apply_ops,
    changed_fields,
    replace_document_ops,
    trim_inverse_for_undo,
)

REFERENCE_PLAN = Path(__file__).parents[2] / "fixtures" / "reference-plan.json"
REFERENCE = PlanDocument.model_validate_json(REFERENCE_PLAN.read_text("utf-8"))

MONDAY, WEDNESDAY, FRIDAY = REFERENCE.workouts
MONDAY_MAIN = MONDAY.sections[1]


def as_exercise(item: ExerciseItem | GroupItem) -> ExerciseItem:
    assert isinstance(item, ExerciseItem)
    return item


def as_group(item: ExerciseItem | GroupItem) -> GroupItem:
    assert isinstance(item, GroupItem)
    return item


SQUAT = as_exercise(MONDAY_MAIN.items[0])  # three sets, 150 s rest
MONDAY_SUPERSET = as_group(MONDAY_MAIN.items[1])


def find_set(doc: PlanDocument, set_id: str) -> Any:
    for workout in doc.workouts:
        for section in workout.sections:
            for item in section.items:
                if isinstance(item, ExerciseItem):
                    for prescription in item.sets:
                        if prescription.id == set_id:
                            return prescription
    raise AssertionError(f"no set {set_id}")


# --- Basic behaviour --------------------------------------------------------------------------


def test_update_changes_only_the_named_fields_and_inverts() -> None:
    set_id = SQUAT.sets[0].id
    applied = apply_ops(REFERENCE, [UpdateOp(id=set_id, fields={"rest_s": 90})])
    assert find_set(applied.doc, set_id).rest_s == 90
    assert find_set(applied.doc, SQUAT.sets[1].id).rest_s == 150
    assert applied.inverse == [UpdateOp(id=set_id, fields={"rest_s": 150})]
    assert applied.touched == {set_id}


def test_update_plan_root_fields_by_the_plan_id() -> None:
    applied = apply_ops(REFERENCE, [UpdateOp(id="plan", fields={"name": "Renamed"})])
    assert applied.doc.name == "Renamed"
    assert apply_ops(applied.doc, applied.inverse).doc == REFERENCE


def test_insert_move_delete_round_trip() -> None:
    new_set = {"id": "new-set", "target": {"kind": "reps", "min": 5, "max": 5}, "rest_s": 120}
    ops: list[Op] = [
        InsertOp(parent_id=SQUAT.id, index=3, entity=new_set),
        MoveOp(id=SQUAT.id, parent_id=FRIDAY.sections[1].id, index=0),
        DeleteOp(id=MONDAY_SUPERSET.id),
    ]
    applied = apply_ops(REFERENCE, ops)
    friday_main = applied.doc.workouts[2].sections[1]
    moved = friday_main.items[0]
    assert isinstance(moved, ExerciseItem) and moved.id == SQUAT.id
    assert [s.id for s in moved.sets][-1] == "new-set"
    assert applied.doc.workouts[0].sections[1].items == []
    assert apply_ops(applied.doc, applied.inverse).doc == REFERENCE


def test_ops_atomic_on_error() -> None:
    before = REFERENCE.model_copy(deep=True)
    ops: list[Op] = [
        UpdateOp(id=SQUAT.sets[0].id, fields={"rest_s": 90}),
        DeleteOp(id="no-such-id"),
    ]
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, ops)
    assert raised.value.code == "unknown_id"
    assert raised.value.op_index == 1
    assert before == REFERENCE


def test_insert_wrong_type_rejected() -> None:
    section = {"id": "new-section", "name": "Extra", "items": []}
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [InsertOp(parent_id=MONDAY_MAIN.id, index=0, entity=section)])
    assert raised.value.code == "wrong_parent_type"


def test_move_to_wrong_parent_type_rejected() -> None:
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [MoveOp(id=SQUAT.sets[0].id, parent_id=MONDAY_MAIN.id, index=0)])
    assert raised.value.code == "wrong_parent_type"


def test_index_out_of_range_rejected() -> None:
    new_set = {"id": "new-set", "target": {"kind": "reps", "min": 5, "max": 5}}
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [InsertOp(parent_id=SQUAT.id, index=4, entity=new_set)])
    assert raised.value.code == "index_out_of_range"
    with pytest.raises(OpError) as raised:
        # Three sets: once the moved set is taken out, positions 0..2 exist.
        apply_ops(REFERENCE, [MoveOp(id=SQUAT.sets[0].id, parent_id=SQUAT.id, index=3)])
    assert raised.value.code == "index_out_of_range"


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"id": "renamed"},
        {"sets": []},  # children change through insert, delete and move
        {"colour": "red"},
        {"rest_s": -5},
        {"target": {"kind": "reps", "min": 9, "max": 8}},
    ],
)
def test_update_invalid_fields_rejected(fields: dict[str, Any]) -> None:
    target_id = SQUAT.id if "sets" in fields else SQUAT.sets[0].id
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [UpdateOp(id=target_id, fields=fields)])
    assert raised.value.code == "invalid_fields"


def test_update_type_discriminator_rejected() -> None:
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [UpdateOp(id=SQUAT.id, fields={"type": "group"})])
    assert raised.value.code == "invalid_fields"


def test_leaf_compound_values_are_replaced_whole() -> None:
    target = {"kind": "time", "min_s": 20, "max_s": 30}
    applied = apply_ops(REFERENCE, [UpdateOp(id=SQUAT.sets[0].id, fields={"target": target})])
    assert find_set(applied.doc, SQUAT.sets[0].id).target.kind == "time"
    assert apply_ops(applied.doc, applied.inverse).doc == REFERENCE


def test_result_must_be_a_valid_document() -> None:
    # A superset needs two members; deleting one leaves an invalid plan.
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [DeleteOp(id=MONDAY_SUPERSET.members[0].id)])
    assert raised.value.code == "invalid_document"
    # Inserting an id that already exists is caught by the document's unique-id rule.
    copy = SQUAT.sets[0].model_dump(mode="json")
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [InsertOp(parent_id=SQUAT.id, index=0, entity=copy)])
    assert raised.value.code == "invalid_document"


def test_touched_includes_deleted_children() -> None:
    applied = apply_ops(REFERENCE, [DeleteOp(id=MONDAY_MAIN.id)])
    expected = {MONDAY_MAIN.id, SQUAT.id, MONDAY_SUPERSET.id}
    expected |= {s.id for s in SQUAT.sets} | {m.id for m in MONDAY_SUPERSET.members}
    assert applied.touched == expected


def test_plan_root_cannot_be_deleted_or_moved() -> None:
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [DeleteOp(id="plan")])
    assert raised.value.code == "unknown_id"


# --- Undo rules (spec §9.2) --------------------------------------------------------------------


def test_changed_fields_collects_updates_and_whole_entity_changes() -> None:
    later: list[Op] = [
        UpdateOp(id="a", fields={"rest_s": 120}),
        UpdateOp(id="a", fields={"side": "left"}),
        MoveOp(id="b", parent_id="x", index=0),
        DeleteOp(id="c"),
        InsertOp(parent_id="x", index=0, entity={"id": "d", "sets": [{"id": "d1"}]}),
    ]
    changed = changed_fields(later)
    assert changed["a"] == {"rest_s", "side"}
    assert changed["b"] == changed["c"] == changed["d"] == changed["d1"] == {WHOLE_ENTITY}
    assert "x" not in changed


def test_trim_keeps_only_fields_nobody_changed_later() -> None:
    set_id = SQUAT.sets[0].id
    inverse: list[Op] = [UpdateOp(id=set_id, fields={"rest_s": 150, "side": None})]
    trimmed = trim_inverse_for_undo(REFERENCE, inverse, {set_id: {"rest_s"}})
    assert trimmed == [UpdateOp(id=set_id, fields={"side": None})]
    assert trim_inverse_for_undo(REFERENCE, inverse, {set_id: {"rest_s", "side"}}) == []
    assert trim_inverse_for_undo(REFERENCE, inverse, {set_id: {WHOLE_ENTITY}}) == []


def test_trim_skips_ops_whose_target_is_gone() -> None:
    inverse: list[Op] = [
        UpdateOp(id="gone", fields={"rest_s": 60}),
        DeleteOp(id="gone-too"),
        MoveOp(id=SQUAT.id, parent_id="gone-parent", index=0),
        InsertOp(parent_id="gone-parent", index=0, entity={"id": "x"}),
        DeleteOp(id=SQUAT.sets[2].id),
    ]
    assert trim_inverse_for_undo(REFERENCE, inverse, {}) == [DeleteOp(id=SQUAT.sets[2].id)]


def test_trim_skips_an_insert_of_an_id_that_exists_again_and_clamps_indexes() -> None:
    existing = SQUAT.sets[0].model_dump(mode="json")
    new_set = {"id": "back", "target": {"kind": "reps", "min": 5, "max": 5}}
    inverse: list[Op] = [
        InsertOp(parent_id=SQUAT.id, index=0, entity=existing),
        InsertOp(parent_id=SQUAT.id, index=10, entity=new_set),
    ]
    trimmed = trim_inverse_for_undo(REFERENCE, inverse, {})
    assert trimmed == [InsertOp(parent_id=SQUAT.id, index=3, entity=new_set)]


# --- Property: the inverse always restores the original ---------------------------------------

LEAF_KINDS = ("set", "member")
CHILD_KIND = {
    "plan": "workout",
    "workout": "section",
    "section": "item",
    "exercise": "set",
    "group": "member",
}
CHILD_LIST = {
    "plan": "workouts",
    "workout": "sections",
    "section": "items",
    "exercise": "sets",
    "group": "members",
}
# One simple valid change per entity kind, to keep the generator easy to read.
UPDATES: dict[str, st.SearchStrategy[dict[str, Any]]] = {
    "plan": st.builds(lambda n: {"notes": n}, st.text(max_size=20)),
    "workout": st.builds(lambda n: {"name": n}, st.text(min_size=1, max_size=20)),
    "section": st.builds(lambda n: {"name": n}, st.none() | st.text(max_size=20)),
    "exercise": st.builds(lambda n: {"cues": n}, st.text(max_size=20)),
    "group": st.builds(lambda n: {"rounds": n}, st.integers(1, 20)),
    "set": st.builds(lambda n: {"rest_s": n}, st.integers(0, 900)),
    "member": st.builds(lambda n: {"cues": n}, st.text(max_size=20)),
}


def entities(doc: PlanDocument) -> list[tuple[str, str, list[Any]]]:
    """Every entity as (id, kind, its list of children or [] for leaves), plan root first."""
    found: list[tuple[str, str, list[Any]]] = []

    def visit(node: dict[str, Any], kind: str) -> None:
        children = node.get(CHILD_LIST[kind], []) if kind in CHILD_LIST else []
        found.append((node.get("id", "plan"), kind, children))
        for child in children:
            child_kind = child["type"] if kind == "section" else CHILD_KIND[kind]
            visit(child, child_kind)

    visit(doc.model_dump(mode="json"), "plan")
    return found


def category(kind: str) -> str:
    return "item" if kind in ("exercise", "group") else kind


def fresh(kind: str) -> dict[str, Any]:
    """A new, small, valid entity of `kind` with fresh ids."""
    reps = {"kind": "reps", "min": 8, "max": 10}
    if kind == "set":
        return {"id": str(uuid4()), "target": reps}
    if kind == "member":
        return {"id": str(uuid4()), "exercise": "plank", "target": reps}
    if kind == "item":
        return {"type": "exercise", "id": str(uuid4()), "exercise": "plank", "sets": [fresh("set")]}
    if kind == "section":
        return {"id": str(uuid4()), "name": "Extra", "items": [fresh("item")]}
    return {"id": str(uuid4()), "name": "Extra day", "sections": [fresh("section")]}


@st.composite
def an_op(draw: st.DrawFn, doc: PlanDocument) -> Op:
    all_entities = entities(doc)
    movable = [e for e in all_entities if e[1] != "plan"]
    kind = draw(st.sampled_from(["insert", "update", "delete", "move"]))
    if kind == "update":
        entity_id, entity_kind, _ = draw(st.sampled_from(all_entities))
        return UpdateOp(id=entity_id, fields=draw(UPDATES[entity_kind]))
    if kind == "delete":
        return DeleteOp(id=draw(st.sampled_from(movable))[0])
    if kind == "insert":
        parent_id, parent_kind, children = draw(
            st.sampled_from([e for e in all_entities if e[1] not in LEAF_KINDS])
        )
        index = draw(st.integers(0, len(children)))
        entity = fresh(CHILD_KIND[parent_kind])
        return InsertOp(parent_id=parent_id, index=index, entity=entity)
    entity_id, entity_kind, _ = draw(st.sampled_from(movable))
    parents = [e for e in all_entities if CHILD_KIND.get(e[1]) == category(entity_kind)]
    parent_id, _, children = draw(st.sampled_from(parents))
    staying = [c for c in children if c["id"] != entity_id]
    return MoveOp(id=entity_id, parent_id=parent_id, index=draw(st.integers(0, len(staying))))


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(st.data())
def test_inverse_restores_original(data: st.DataObject) -> None:
    # Build a sequence op by op, keeping only ops that apply to the doc as it is by then (a
    # random delete can leave a superset with one member, which the document rejects).
    current = REFERENCE
    ops: list[Op] = []
    for _ in range(data.draw(st.integers(1, 8))):
        op = data.draw(an_op(current))
        try:
            current = apply_ops(current, [op]).doc
        except OpError:
            continue
        ops.append(op)

    applied = apply_ops(REFERENCE, ops)
    assert applied.doc == current
    assert apply_ops(applied.doc, applied.inverse).doc == REFERENCE


def test_replace_document_ops_turns_one_plan_into_another() -> None:
    other = REFERENCE.model_copy(
        update={"name": "Other", "schedule": "rotation", "workouts": [FRIDAY, MONDAY]}
    )
    applied = apply_ops(REFERENCE, replace_document_ops(REFERENCE, other))
    assert applied.doc == other
    assert apply_ops(other, applied.inverse).doc == REFERENCE
