"""The plan ops engine: id-addressed edits, their inverses, and the undo rules. No database."""

from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from gymtracker.plans.document import ExerciseItem, GroupItem, PlanDocument
from gymtracker.plans.ops import (
    NEW_CHILDREN,
    POSITION,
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


def test_insert_of_an_existing_id_rejected() -> None:
    twin = SQUAT.sets[0].model_dump(mode="json")
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, [InsertOp(parent_id=SQUAT.id, index=0, entity=twin)])
    assert raised.value.code == "duplicate_id"


def test_insert_twin_then_delete_is_rejected_not_misapplied() -> None:
    # Regression: the twin was accepted, the delete then removed the original, and only one
    # copy survived, so the end check passed and the inverse restored the wrong set.
    warmup_exercise = as_exercise(MONDAY.sections[0].items[0])
    twin = {**SQUAT.sets[0].model_dump(mode="json"), "rest_s": 5}
    ops: list[Op] = [
        InsertOp(parent_id=warmup_exercise.id, index=0, entity=twin),
        DeleteOp(id=SQUAT.sets[0].id),
    ]
    with pytest.raises(OpError) as raised:
        apply_ops(REFERENCE, ops)
    assert (raised.value.code, raised.value.op_index) == ("duplicate_id", 0)


def test_insert_with_repeated_or_reserved_ids_rejected() -> None:
    reps = {"kind": "reps", "min": 5, "max": 5}
    repeated = {
        "type": "exercise",
        "id": "new-item",
        "exercise": "plank",
        "sets": [{"id": "same", "target": reps}, {"id": "same", "target": reps}],
    }
    reserved = {"id": "plan", "target": reps}
    for parent_id, entity in [(MONDAY_MAIN.id, repeated), (SQUAT.id, reserved)]:
        with pytest.raises(OpError) as raised:
            apply_ops(REFERENCE, [InsertOp(parent_id=parent_id, index=0, entity=entity)])
        assert raised.value.code == "duplicate_id"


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


def test_changed_fields_collects_fields_positions_and_new_children() -> None:
    later: list[Op] = [
        UpdateOp(id="a", fields={"rest_s": 120}),
        UpdateOp(id="a", fields={"side": "left"}),
        MoveOp(id="b", parent_id="x", index=0),
        DeleteOp(id="c"),
        InsertOp(parent_id="y", index=0, entity={"id": "d", "sets": [{"id": "d1"}]}),
    ]
    changed = changed_fields(later)
    assert changed["a"] == {"rest_s", "side"}
    assert changed["b"] == {POSITION}  # a move changes the place, not the fields
    assert changed["c"] == changed["d"] == changed["d1"] == {WHOLE_ENTITY}
    assert changed["x"] == changed["y"] == {NEW_CHILDREN}


def test_undo_update_still_applies_after_a_later_move() -> None:
    # Regression (a): rev 2 sets the rest, rev 3 reorders that set; undoing rev 2 must still
    # restore the rest.
    set_id = SQUAT.sets[0].id
    rev2 = apply_ops(REFERENCE, [UpdateOp(id=set_id, fields={"rest_s": 30})])
    rev3_ops: list[Op] = [MoveOp(id=set_id, parent_id=SQUAT.id, index=2)]
    rev3 = apply_ops(rev2.doc, rev3_ops)
    trimmed = trim_inverse_for_undo(rev3.doc, rev2.inverse, changed_fields(rev3_ops))
    assert trimmed == [UpdateOp(id=set_id, fields={"rest_s": 150})]
    undone = apply_ops(rev3.doc, trimmed).doc
    assert find_set(undone, set_id).rest_s == 150
    assert as_exercise(undone.workouts[0].sections[1].items[0]).sets[2].id == set_id  # rev 3 kept


def test_undo_move_keeps_a_later_move() -> None:
    # Regression (b): rev 2 moves the squat Monday -> Friday, rev 3 Friday -> Wednesday;
    # undoing rev 2 must not pull it back to Monday.
    rev2 = apply_ops(REFERENCE, [MoveOp(id=SQUAT.id, parent_id=FRIDAY.sections[1].id, index=0)])
    rev3_ops: list[Op] = [MoveOp(id=SQUAT.id, parent_id=WEDNESDAY.sections[1].id, index=0)]
    rev3 = apply_ops(rev2.doc, rev3_ops)
    assert trim_inverse_for_undo(rev3.doc, rev2.inverse, changed_fields(rev3_ops)) == []


def test_undo_insert_keeps_later_work_inside_it() -> None:
    # Regression (c): rev 2 adds a section, rev 3 moves an existing exercise into it; undoing
    # rev 2 must not delete the section and the exercise with it.
    section = {"id": "new-section", "name": "Extra", "items": []}
    rev2 = apply_ops(REFERENCE, [InsertOp(parent_id=MONDAY.id, index=0, entity=section)])
    rev3_ops: list[Op] = [MoveOp(id=SQUAT.id, parent_id="new-section", index=0)]
    rev3 = apply_ops(rev2.doc, rev3_ops)
    assert trim_inverse_for_undo(rev3.doc, rev2.inverse, changed_fields(rev3_ops)) == []
    # An update inside the inserted entity is later work too.
    new_set = {"id": "new-set", "target": {"kind": "reps", "min": 5, "max": 5}}
    rev2 = apply_ops(REFERENCE, [InsertOp(parent_id=SQUAT.id, index=0, entity=new_set)])
    rev3_ops = [UpdateOp(id="new-set", fields={"rest_s": 200})]
    rev3 = apply_ops(rev2.doc, rev3_ops)
    assert trim_inverse_for_undo(rev3.doc, rev2.inverse, changed_fields(rev3_ops)) == []
    # Untouched by later revisions, the insert is undone as usual.
    assert trim_inverse_for_undo(rev2.doc, rev2.inverse, {}) == [DeleteOp(id="new-set")]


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


# A pair and a split replace what was there: the app sends the new things and takes the old out in
# one change (frontend features/plan/ops.ts, `pairAsSuperset` and `splitGroup`).

LUNGE: dict[str, Any] = {
    "type": "exercise",
    "id": "lunge",
    "exercise": "walking_lunge",
    "sets": [{"id": "lunge-1", "target": {"kind": "reps", "min": 8, "max": 10}, "rest_s": 90}],
}
WITH_LUNGE = apply_ops(REFERENCE, [InsertOp(parent_id=MONDAY_MAIN.id, index=1, entity=LUNGE)]).doc
PAIR: list[Op] = [
    InsertOp(
        parent_id=MONDAY_MAIN.id,
        index=0,
        entity={
            "type": "group",
            "id": "pair",
            "kind": "superset",
            "rounds": 3,
            "rest_after_round_s": 150,
            "members": [
                {"id": f"pair-{n}", "exercise": slug, "target": LUNGE["sets"][0]["target"]}
                for n, slug in enumerate((SQUAT.exercise, LUNGE["exercise"]))
            ],
        },
    ),
    DeleteOp(id=SQUAT.id),
    DeleteOp(id="lunge"),
]
SPLIT: list[Op] = [
    *(
        InsertOp(
            parent_id=MONDAY_MAIN.id,
            index=1 + n,
            entity={**LUNGE, "id": f"split-{n}", "sets": [{**LUNGE["sets"][0], "id": f"s-{n}"}]},
        )
        for n in range(2)
    ),
    DeleteOp(id=MONDAY_SUPERSET.id),
]


def monday_ids(doc: PlanDocument) -> list[str]:
    return [item.id for item in doc.workouts[0].sections[1].items]


def undo_after(doc: PlanDocument, ops: list[Op], later: list[Op]) -> list[Op]:
    """What undoing `ops` would do after `later`."""
    first = apply_ops(doc, ops)
    now = apply_ops(first.doc, later).doc
    return trim_inverse_for_undo(now, first.inverse, changed_fields(later), ops)


@pytest.mark.parametrize(("doc", "ops"), [(WITH_LUNGE, PAIR), (REFERENCE, SPLIT)])
def test_undo_of_a_replacement_puts_back_what_was_there(doc: PlanDocument, ops: list[Op]) -> None:
    elsewhere: list[Op] = [UpdateOp(id=FRIDAY.id, fields={"name": "Legs"})]
    trimmed = undo_after(doc, ops, elsewhere)
    undone = apply_ops(apply_ops(doc, ops).doc, trimmed).doc
    assert monday_ids(undone) == monday_ids(doc)


@pytest.mark.parametrize(
    ("doc", "ops", "later"),
    [
        (WITH_LUNGE, PAIR, [UpdateOp(id="pair", fields={"rounds": 4})]),
        (WITH_LUNGE, PAIR, [UpdateOp(id="pair-1", fields={"cues": "Slow"})]),
        (WITH_LUNGE, PAIR, [MoveOp(id="pair", parent_id=FRIDAY.sections[1].id, index=0)]),
        (WITH_LUNGE, PAIR, [DeleteOp(id="pair")]),
        # One of the two was changed: the other one must not go either.
        (REFERENCE, SPLIT, [UpdateOp(id="s-0", fields={"rest_s": 30})]),
        (REFERENCE, SPLIT, [DeleteOp(id="split-1")]),
    ],
)
def test_undo_of_a_replacement_changed_later_does_nothing(
    doc: PlanDocument, ops: list[Op], later: list[Op]
) -> None:
    assert undo_after(doc, ops, later) == []


def test_undo_of_a_replacement_leaves_other_sections_to_be_undone() -> None:
    ops: list[Op] = [*PAIR, UpdateOp(id=FRIDAY.id, fields={"name": "Legs"})]
    later: list[Op] = [UpdateOp(id="pair", fields={"rounds": 4})]
    assert undo_after(WITH_LUNGE, ops, later) == [
        UpdateOp(id=FRIDAY.id, fields={"name": FRIDAY.name})
    ]


def test_undo_of_a_restore_still_goes_workout_by_workout() -> None:
    # A restore deletes every workout and puts it back with the same id, so one changed later
    # stays as it is and the others still go back.
    renamed = apply_ops(
        REFERENCE, [UpdateOp(id=w.id, fields={"name": "X"}) for w in (MONDAY, FRIDAY)]
    )
    ops = replace_document_ops(renamed.doc, REFERENCE)
    later: list[Op] = [UpdateOp(id=MONDAY.id, fields={"notes": "Later"})]
    restored = apply_ops(renamed.doc, ops)
    now = apply_ops(restored.doc, later).doc
    trimmed = trim_inverse_for_undo(now, restored.inverse, changed_fields(later), ops)
    undone = apply_ops(now, trimmed).doc
    assert {w.id: w.name for w in undone.workouts}[MONDAY.id] == MONDAY.name
    assert {w.id: w.name for w in undone.workouts}[FRIDAY.id] == "X"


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
    # Once every workout is deleted only the plan is left: it can be updated or filled.
    kind = draw(
        st.sampled_from(["insert", "update", "delete", "move"] if movable else ["insert", "update"])
    )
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


@st.composite
def an_insert_of_an_existing_id(draw: st.DrawFn, doc: PlanDocument) -> InsertOp:
    """A valid-looking new entity that reuses the id of an entity of the same kind."""
    movable = [e for e in entities(doc) if e[1] != "plan"]
    entity_id, entity_kind, _ = draw(st.sampled_from(movable))
    parents = [e for e in entities(doc) if CHILD_KIND.get(e[1]) == category(entity_kind)]
    parent_id, _, children = draw(st.sampled_from(parents))
    entity = {**fresh(category(entity_kind)), "id": entity_id}
    return InsertOp(parent_id=parent_id, index=draw(st.integers(0, len(children))), entity=entity)


def assert_existing_id_rejected(doc: PlanDocument, op: InsertOp) -> None:
    before = doc.model_copy(deep=True)
    with pytest.raises(OpError) as raised:
        apply_ops(doc, [op])
    assert raised.value.code == "duplicate_id"
    assert doc == before


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(st.data())
def test_inverse_restores_original(data: st.DataObject) -> None:
    # Build a sequence op by op, keeping only ops that apply to the doc as it is by then (a
    # random delete can leave a superset with one member, which the document rejects).
    current = REFERENCE
    ops: list[Op] = []
    for _ in range(data.draw(st.integers(1, 8))):
        has_entities = any(kind != "plan" for _, kind, _ in entities(current))
        if has_entities and data.draw(st.integers(0, 9)) == 0:
            assert_existing_id_rejected(current, data.draw(an_insert_of_an_existing_id(current)))
            continue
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


@settings(max_examples=50, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(st.data())
def test_undo_of_the_last_revision_restores_the_one_before(data: st.DataObject) -> None:
    # A random history of revisions of one to three ops each. Undoing the newest one "only
    # this" (no later revisions, so nothing is trimmed) must give back revision n-1 exactly.
    snapshots = [REFERENCE]
    inverses: list[list[Op]] = []
    for _ in range(data.draw(st.integers(1, 4))):
        ops: list[Op] = []
        current = snapshots[-1]
        for _ in range(data.draw(st.integers(1, 3))):
            op = data.draw(an_op(current))
            try:
                current = apply_ops(current, [op]).doc
            except OpError:
                continue
            ops.append(op)
        if not ops:
            continue
        applied = apply_ops(snapshots[-1], ops)
        snapshots.append(applied.doc)
        inverses.append(applied.inverse)
    if not inverses:
        return

    undo = trim_inverse_for_undo(snapshots[-1], inverses[-1], changed_fields([]))
    assert apply_ops(snapshots[-1], undo).doc == snapshots[-2]
