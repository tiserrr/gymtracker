"""Plan operations: the one way a plan document changes.

The plan editor, undo, and (in stage 2) AI agents all describe a change as a short list of ops:

    insert  put a new entity into a parent's list at an index
    update  replace some leaf fields of one entity
    delete  remove an entity (and everything inside it)
    move    take an entity out of its list and put it into another (or the same) list

Ops address entities by id, never by position, so an op written against one revision still
means the same thing after unrelated edits. The plan itself has the id "plan".

`apply_ops` is pure and all-or-nothing: it works on a copy, and only returns if every op
applied and the result is a valid `PlanDocument`. Next to the new document it returns the
inverse ops (applied to the result they give back the original) and the ids it touched. Those
two are what revisions store to make undo and conflict detection possible.

How it works: the document is turned into plain JSON (dicts and lists), each op edits that tree
in place, and the finished tree is validated as a `PlanDocument` again.
"""

import copy
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from gymtracker.plans.document import (
    PLAN_ID,
    ExerciseItem,
    GroupItem,
    GroupMember,
    Id,
    Item,
    PlanDocument,
    Section,
    SetPrescription,
    Workout,
)

# --- The ops ------------------------------------------------------------------------------


class _Op(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class InsertOp(_Op):
    """Insert `entity` (plain JSON, checked against the parent's child type) at `index`."""

    op: Literal["insert"] = "insert"
    parent_id: Id
    index: int = Field(ge=0)
    entity: dict[str, Any]


class UpdateOp(_Op):
    """Replace leaf fields of one entity. Child lists change through the other ops."""

    op: Literal["update"] = "update"
    id: Id
    fields: dict[str, Any]


class DeleteOp(_Op):
    op: Literal["delete"] = "delete"
    id: Id


class MoveOp(_Op):
    """Move an entity to `index` in `parent_id`'s list (counted after taking it out)."""

    op: Literal["move"] = "move"
    id: Id
    parent_id: Id
    index: int = Field(ge=0)


Op = Annotated[InsertOp | UpdateOp | DeleteOp | MoveOp, Field(discriminator="op")]
OpList = TypeAdapter(list[Op])
MOST_OPS = 500  # in one change


class OpError(Exception):
    """An op cannot be applied. `code` is one of:

    unknown_id         an id (or parent id) is not in the plan
    duplicate_id       an insert brings an id the plan already has (or repeats one)
    wrong_parent_type  that kind of entity cannot live in that parent
    index_out_of_range the index is past the end of the parent's list
    invalid_fields     an update names a field it may not change, or gives a bad value
    invalid_document   every op applied, but the result breaks a plan-wide rule
                       (duplicate ids, two workouts on one weekday, a one-member superset)

    `op_index` is the position of the failing op in the list (None for invalid_document). `why` says
    more to someone who cannot look it up: what the model found wrong, or the fields an update of
    that entity may set. It can hold what was sent, so it is not for logs.
    """

    def __init__(
        self,
        code: str,
        op_index: int | None = None,
        why: ValidationError | list[str] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.op_index = op_index
        self.why = why


@dataclass(frozen=True)
class AppliedOps:
    doc: PlanDocument
    inverse: list[Op]
    touched: set[str]


# --- The tree's shape ---------------------------------------------------------------------

# Entity kinds in the tree: plan, workout, section, exercise, group, set, member. Exercises and
# groups are both "item"s: they share one list type.
#
# For each kind that has children: the key of its child list, and what kind of entity goes in.
CHILDREN: dict[str, tuple[str, str]] = {
    "plan": ("workouts", "workout"),
    "workout": ("sections", "section"),
    "section": ("items", "item"),
    "exercise": ("sets", "set"),
    "group": ("members", "member"),
}

# Validators for an entity that is going into a list, by the list's child type.
CHILD_VALIDATORS: dict[str, TypeAdapter[Any]] = {
    "workout": TypeAdapter(Workout),
    "section": TypeAdapter(Section),
    "item": TypeAdapter(Item),
    "set": TypeAdapter(SetPrescription),
    "member": TypeAdapter(GroupMember),
}

MODELS: dict[str, type[BaseModel]] = {
    "plan": PlanDocument,
    "workout": Workout,
    "section": Section,
    "exercise": ExerciseItem,
    "group": GroupItem,
    "set": SetPrescription,
    "member": GroupMember,
}


def _child_type(kind: str) -> str:
    """What list an entity of this kind can sit in: items share one list type."""
    return "item" if kind in ("exercise", "group") else kind


def _updatable_fields(kind: str) -> set[str]:
    """Leaf fields an update may set: not the id, not the item `type`, not a child list.

    Compound leaf values (a target, the warm-up config, the plan's substitutions) count as one
    field and are replaced whole.
    """
    fields = set(MODELS[kind].model_fields) - {"id", "type"}
    if kind in CHILDREN:
        fields.discard(CHILDREN[kind][0])
    return fields


@dataclass
class _Node:
    """One entity found in the tree, with where it sits."""

    id: str
    kind: str
    entity: dict[str, Any]
    parent_id: str | None  # None only for the plan
    siblings: list[dict[str, Any]]  # the list that holds it ([] for the plan)


def _walk(node: _Node) -> Iterator[_Node]:
    """The entity and every one inside it, depth-first in document order."""
    yield node
    if node.kind not in CHILDREN:
        return
    key, child_type = CHILDREN[node.kind]
    children: list[dict[str, Any]] = node.entity[key]
    for child in children:
        yield from _walk(_node(child, child_type, node.id, children))


def _node(
    entity: dict[str, Any], child_type: str, parent_id: str, siblings: list[dict[str, Any]]
) -> _Node:
    kind = entity["type"] if child_type == "item" else child_type
    return _Node(entity["id"], kind, entity, parent_id, siblings)


def _index(tree: dict[str, Any]) -> dict[str, _Node]:
    """Every entity by its id. `_apply_one` keeps it up to date, so it is made once for all ops:
    made anew for each, many ops on a big plan would hold up the whole server."""
    return {node.id: node for node in _walk(_Node(PLAN_ID, "plan", tree, None, []))}


def _id_list(entity: dict[str, Any]) -> list[str]:
    """The entity's own id and every id nested in it, repeats kept (works on any plain JSON)."""
    found: list[str] = []
    if isinstance(entity.get("id"), str):
        found.append(entity["id"])
    for value in entity.values():
        if isinstance(value, list):
            for child in value:
                if isinstance(child, dict):
                    found += _id_list(child)
    return found


def _ids_inside(entity: dict[str, Any]) -> set[str]:
    return set(_id_list(entity))


# --- Applying ops -------------------------------------------------------------------------


def apply_ops(doc: PlanDocument, ops: Iterable[Op]) -> AppliedOps:
    """Apply `ops` in order to a copy of `doc`. Raises `OpError`; `doc` is never changed."""
    tree = doc.model_dump(mode="json")
    nodes = _index(tree)
    inverse: list[Op] = []
    touched: set[str] = set()
    for position, op in enumerate(ops):
        try:
            undo_op, op_touched = _apply_one(nodes, op)
        except OpError as error:
            raise OpError(error.code, position, error.why) from None
        # Undo runs backwards: the last change is reversed first.
        inverse.insert(0, undo_op)
        touched |= op_touched
    try:
        result = PlanDocument.model_validate(tree)
    except ValidationError as error:
        raise OpError("invalid_document", why=error) from None
    return AppliedOps(doc=result, inverse=inverse, touched=touched)


def _apply_one(nodes: dict[str, _Node], op: Op) -> tuple[Op, set[str]]:
    """Apply one op in place, to the tree behind `nodes` and to `nodes`. Returns the op that
    reverses it and the ids it touched."""
    match op:
        case InsertOp():
            parent = _existing(nodes, op.parent_id)
            child_type, entity = _as_child(op.entity, parent)
            new_ids = _id_list(entity)
            # Ids must stay unique at every step, not only at the end: a later op in the same
            # list addresses an id and must find exactly one entity.
            if len(set(new_ids)) != len(new_ids) or set(new_ids) & nodes.keys():
                raise OpError("duplicate_id")
            children = _child_list(parent, child_type)
            if op.index > len(children):
                raise OpError("index_out_of_range")
            children.insert(op.index, entity)
            new = _node(entity, child_type, parent.id, children)
            nodes.update({node.id: node for node in _walk(new)})
            return DeleteOp(id=entity["id"]), _ids_inside(entity)

        case UpdateOp():
            node = _existing(nodes, op.id)
            old_values, new_values = _validated_update(node, op.fields)
            node.entity.update(new_values)
            return UpdateOp(id=op.id, fields=old_values), {op.id}

        case DeleteOp():
            node = _movable(nodes, op.id)
            position = _position(node)
            del node.siblings[position]
            assert node.parent_id is not None
            restore = InsertOp(
                parent_id=node.parent_id, index=position, entity=copy.deepcopy(node.entity)
            )
            gone = _ids_inside(node.entity)
            for entity_id in gone:
                del nodes[entity_id]
            return restore, gone

        case MoveOp():
            node = _movable(nodes, op.id)
            parent = _existing(nodes, op.parent_id)
            target = _child_list(parent, _child_type(node.kind))
            staying = len(target) - (1 if target is node.siblings else 0)
            if op.index > staying:
                raise OpError("index_out_of_range")
            old_position = _position(node)
            assert node.parent_id is not None
            back = MoveOp(id=op.id, parent_id=node.parent_id, index=old_position)
            del node.siblings[old_position]
            target.insert(op.index, node.entity)
            node.parent_id, node.siblings = parent.id, target
            return back, {op.id}

    raise AssertionError(f"unhandled op {op!r}")  # pragma: no cover - the union is closed


def _existing(nodes: dict[str, _Node], entity_id: str) -> _Node:
    if entity_id not in nodes:
        raise OpError("unknown_id")
    return nodes[entity_id]


def _movable(nodes: dict[str, _Node], entity_id: str) -> _Node:
    """An entity that sits in a list. The plan itself cannot be deleted or moved."""
    if entity_id == PLAN_ID:
        raise OpError("unknown_id")
    return _existing(nodes, entity_id)


def _child_list(parent: _Node, child_type: str) -> list[dict[str, Any]]:
    """The parent's child list, if `child_type` is what it holds."""
    if parent.kind not in CHILDREN or CHILDREN[parent.kind][1] != child_type:
        raise OpError("wrong_parent_type")
    children: list[dict[str, Any]] = parent.entity[CHILDREN[parent.kind][0]]
    return children


def _as_child(entity: dict[str, Any], parent: _Node) -> tuple[str, dict[str, Any]]:
    """Validate a new entity. Returns its child type and its normalised JSON (defaults filled).

    The parent's own child type is tried first, then the others, so that a valid entity of the
    wrong kind (a section under a section) is reported as `wrong_parent_type`, and something
    that is no valid entity at all as `invalid_fields`.
    """
    expected = CHILDREN[parent.kind][1] if parent.kind in CHILDREN else None
    candidates = sorted(CHILD_VALIDATORS, key=lambda child_type: child_type != expected)
    why: ValidationError | None = None
    for child_type in candidates:
        validator = CHILD_VALIDATORS[child_type]
        try:
            validated = validator.validate_python(entity)
        except ValidationError as error:
            why = why or error
            continue
        dumped: dict[str, Any] = validator.dump_python(validated, mode="json")
        return child_type, dumped
    raise OpError("invalid_fields", why=why)


def _position(node: _Node) -> int:
    """Where the entity sits in its list (found by identity, not by equality)."""
    return next(i for i, sibling in enumerate(node.siblings) if sibling is node.entity)


def _validated_update(node: _Node, fields: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Check an update against the entity's model. Returns (old values, new values), both as
    normalised JSON and with exactly the updated field names."""
    allowed = _updatable_fields(node.kind)
    if not fields or not set(fields) <= allowed:
        raise OpError("invalid_fields", why=sorted(allowed))
    candidate = {**node.entity, **fields}
    if node.kind == "plan":
        # Check the plan's own fields only; plan-wide rules (unique weekdays) are checked on the
        # final result, when every op of the list has been applied.
        candidate["workouts"] = []
    try:
        updated = MODELS[node.kind].model_validate(candidate)
    except ValidationError as error:
        raise OpError("invalid_fields", why=error) from None
    new_json = updated.model_dump(mode="json")
    old_values = {name: copy.deepcopy(node.entity[name]) for name in fields}
    new_values = {name: new_json[name] for name in fields}
    return old_values, new_values


def replace_document_ops(current: PlanDocument, wanted: PlanDocument) -> list[Op]:
    """Ops that turn `current` into `wanted`: replace every workout, then set the plan's fields.

    Coarse (everything counts as touched) but simple, and it makes "restore the plan as it was"
    an ordinary revision with ops and an inverse, so it can be undone like any other.
    """
    fields = wanted.model_dump(mode="json")
    workouts = fields.pop("workouts")
    ops: list[Op] = [DeleteOp(id=workout.id) for workout in current.workouts]
    ops += [
        InsertOp(parent_id=PLAN_ID, index=position, entity=workout)
        for position, workout in enumerate(workouts)
    ]
    ops.append(UpdateOp(id=PLAN_ID, fields=fields))
    return ops


# --- Undo of one revision ("undo only this change", spec §9.2) ---------------------------------

# Markers in `changed_fields`. Field names never start with "*" or "@", so they cannot clash.
WHOLE_ENTITY = "*"  # inserted or deleted: every field counts as changed
POSITION = "@position"  # moved: its place changed, its fields did not
NEW_CHILDREN = "@children"  # something was inserted or moved into it


def changed_fields(ops: Iterable[Op]) -> dict[str, set[str]]:
    """What `ops` changed, per id: field names and/or the markers above.

    Used with the ops of every revision after the one being undone, so that undo keeps the
    newer values and never throws away later work.
    """
    changed: dict[str, set[str]] = defaultdict(set)
    for op in ops:
        match op:
            case UpdateOp():
                changed[op.id] |= set(op.fields)
            case InsertOp():
                for entity_id in _ids_inside(op.entity):
                    changed[entity_id].add(WHOLE_ENTITY)
                changed[op.parent_id].add(NEW_CHILDREN)
            case DeleteOp():
                changed[op.id].add(WHOLE_ENTITY)
            case MoveOp():
                changed[op.id].add(POSITION)
                changed[op.parent_id].add(NEW_CHILDREN)
    return dict(changed)


def trim_inverse_for_undo(
    doc: PlanDocument,
    inverse: list[Op],
    changed_later: dict[str, set[str]],
    forward: Iterable[Op] = (),
) -> list[Op]:
    """The part of a revision's inverse that can still be applied to today's `doc`.

    Later revisions may have changed the plan since. Going through the inverse in order:
    - an op whose entity (or parent) no longer exists is skipped;
    - an insert of an id that exists again is skipped;
    - an update drops fields a later revision changed (newer values win), and is skipped if
      none are left;
    - a move is skipped if a later revision moved the entity again (the newer place wins);
    - a delete (undoing an insert) is skipped if a later revision changed anything inside the
      entity or put anything into it, so later work is never thrown away;
    - an index past the end of today's list is moved to the end;
    - what replaced something (two exercises made a superset, or a superset split) goes back
      whole or not at all, see `_kept_replacements`. `forward` is the revision's own ops, which
      say where each thing was put.

    Raises `OpError` if a kept op still cannot apply (the caller reports it).
    """
    tree = doc.model_dump(mode="json")
    nodes = _index(tree)
    skipped = _kept_replacements(nodes, inverse, changed_later, forward)
    kept: list[Op] = []
    for op in inverse:
        if _entity_id(op) in skipped:
            continue
        adjusted = _still_applicable(op, nodes, changed_later)
        if adjusted is None:
            continue
        _apply_one(nodes, adjusted)
        kept.append(adjusted)
    return kept


def _entity_id(op: Op) -> str:
    return str(op.entity["id"]) if isinstance(op, InsertOp) else op.id


def _kept_replacements(
    nodes: dict[str, _Node],
    inverse: list[Op],
    changed_later: dict[str, set[str]],
    forward: Iterable[Op],
) -> set[str]:
    """The ids whose deletes and inserts are left out, because what the revision put in their
    place was changed since and stays: with both the new and the old in one parent, everything
    would be there twice; with only some of the new gone, part of it would be lost.

    An id both deleted and inserted is the same thing put back (a restore), not a replacement.
    """
    put_in = {_entity_id(op): op.parent_id for op in forward if isinstance(op, InsertOp)}
    deleted = {op.id: put_in.get(op.id) for op in inverse if isinstance(op, DeleteOp)}
    inserted = {_entity_id(op): op.parent_id for op in inverse if isinstance(op, InsertOp)}
    going = {id_: parent for id_, parent in deleted.items() if id_ not in inserted}
    coming = {id_: parent for id_, parent in inserted.items() if id_ not in deleted}
    stays = {
        parent
        for id_, parent in going.items()
        if id_ not in nodes or _ids_inside(nodes[id_].entity) & changed_later.keys()
    }
    replaced = stays & set(coming.values())
    return {id_ for id_, parent in (going | coming).items() if parent in replaced}


def _still_applicable(
    op: Op, nodes: dict[str, _Node], changed_later: dict[str, set[str]]
) -> Op | None:
    match op:
        case UpdateOp():
            if op.id not in nodes:
                return None
            newer = changed_later.get(op.id, set())
            if WHOLE_ENTITY in newer:
                return None
            fields = {name: value for name, value in op.fields.items() if name not in newer}
            return UpdateOp(id=op.id, fields=fields) if fields else None

        case DeleteOp():
            if op.id not in nodes:
                return None
            inside = _ids_inside(nodes[op.id].entity)
            return None if inside & changed_later.keys() else op

        case InsertOp():
            if op.parent_id not in nodes or _ids_inside(op.entity) & nodes.keys():
                return None
            parent = nodes[op.parent_id]
            if parent.kind not in CHILDREN:
                return None
            length = len(parent.entity[CHILDREN[parent.kind][0]])
            return op.model_copy(update={"index": min(op.index, length)})

        case MoveOp():
            if op.id not in nodes or op.parent_id not in nodes:
                return None
            if changed_later.get(op.id, set()) & {POSITION, WHOLE_ENTITY}:
                return None
            node, parent = nodes[op.id], nodes[op.parent_id]
            if parent.kind not in CHILDREN:
                return None
            children = parent.entity[CHILDREN[parent.kind][0]]
            staying = len(children) - (1 if children is node.siblings else 0)
            return op.model_copy(update={"index": min(op.index, staying)})

    raise AssertionError(f"unhandled op {op!r}")  # pragma: no cover - the union is closed
