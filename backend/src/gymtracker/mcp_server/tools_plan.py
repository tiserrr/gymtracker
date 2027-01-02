"""The tools that change a plan or say which one is followed, and the one that makes a private
exercise.

They call the services the app uses, so a change by an agent is a revision like any other: checked,
in the history, and to be undone. What is added here is what a person in front of the screen does
not need:

- A reason with every change, and the agent's own name next to it.
- `base_revision_id`: which version the agent read. If the plan has moved on, nothing is changed.
  That also makes a call that is sent twice harmless. `create_plan` and `create_exercise` have no
  such version, so they look for what the first call made. `follow_plan` changes no plan: it takes
  the plan the person followed when the agent looked, and no reason, since nothing would show it.
- Only exercises that exist. Those a plan had before may be gone by now, and stay.
- Bounds, because everything made here stays: how much at once, and how much in a day.

Texts come in plain. One copied from an answer may keep its `user_text` mark, which is taken off
(`unmarked`). Everything happens inside `tool_call`, the answer too: all of it is kept, or nothing.
"""

import json
import re
from collections.abc import Iterator
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from mcp.server import MCPServer
from mcp_types import ToolAnnotations
from pydantic import (
    BaseModel,
    Field,
    ValidationError,
    WithJsonSchema,
)
from sqlalchemy import func, select

from gymtracker.audit.service import AuditAction, record, times_today
from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise
from gymtracker.exercises.routes import find_exercise, locale_of
from gymtracker.exercises.search import search_exercises as search
from gymtracker.exercises.service import BodyRegion, ExerciseIn, Measure
from gymtracker.exercises.service import create_exercise as make_exercise
from gymtracker.mcp_server.calls import ToolContext, tool_call
from gymtracker.mcp_server.results import (
    LIST_BYTES,
    SHORTER,
    AgentToolError,
    UserText,
    first_that_fit,
    marked,
    tool_error,
)
from gymtracker.mcp_server.sent import (
    MOST_NAMED,
    NO_HEALTH_IN_PLANS,
    Reason,
    ReasonNotKept,
    ShortText,
    Text,
    Words,
    inlined,
    must_exist,
    storable,
    unmarked,
)
from gymtracker.mcp_server.tools_read import (
    OUTLINE,
    Cut,
    PlanChange,
    PredictedWorkout,
    find_plan,
    id_of,
    id_words,
    in_words,
    known_values,
    names_in,
    no_such_exercise,
    plan_change,
    settings_of,
    slug_to_find,
)
from gymtracker.oauth.scopes import Scope
from gymtracker.plans import service as plans
from gymtracker.plans.describe import ChangeLine
from gymtracker.plans.document import (
    PLAN_ID,
    ExerciseItem,
    PlanDocument,
    plan_document_json_schema,
)
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.plans.ops import CHILDREN, MOST_OPS, Op, OpError, OpList, UpdateOp
from gymtracker.plans.prediction import predict_plan, slugs_in
from gymtracker.plans.service import Actor
from gymtracker.users.models import UserSettings

# What agents can make for one person. The largest real plans have about 40 KB.
MOST_PLAN_BYTES = 150_000
MOST_PLANS = 50
MOST_EXERCISES = 200
MOST_CHANGES_A_DAY = 100
SIMILAR = 5  # exercises named when a new one looks like them


# --- What agents send -----------------------------------------------------------------------


PlanId = Annotated[Text, Field(max_length=64, description="From get_plan or get_profile.")]
Base = Annotated[
    Text,
    Field(
        max_length=64,
        description="The `revision_id` of the plan as you read it. If the plan has changed since, "
        "nothing is done.",
    ),
]


def _without_required_ids(schema: Any) -> Any:
    if isinstance(schema, list):
        return [_without_required_ids(inner) for inner in schema]
    if not isinstance(schema, dict):
        return schema
    return {
        key: [name for name in value if name != "id"]
        if key == "required"
        else _without_required_ids(value)
        for key, value in schema.items()
    }


Document = Annotated[
    dict[str, Any],
    WithJsonSchema(_without_required_ids(inlined(plan_document_json_schema()))),
    Field(
        description="The whole plan, in the form get_plan gives it. weekday 0 is Monday, "
        "weights are kilograms, rest and times are seconds, `exercise` is a slug. Leave out every "
        f"`id`: they are made. {NO_HEALTH_IN_PLANS}"
    ),
]
_OPS_SCHEMA = OpList.json_schema()
Operation = Annotated[
    dict[str, Any],
    WithJsonSchema(inlined({**_OPS_SCHEMA["items"], "$defs": _OPS_SCHEMA["$defs"]})),
]


# --- Checking it ----------------------------------------------------------------------------


def _texts(value: Any) -> Iterator[str]:
    """Every text in it, the names of fields too."""
    if isinstance(value, dict):
        for key, inner in value.items():
            yield key
            yield from _texts(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _texts(inner)
    elif isinstance(value, str):
        yield value


async def _check_texts(call: ToolContext, sent: Any) -> None:
    """Refuses what cannot be stored, and a long text that get_plan had cut: saved, it would
    replace the whole one. It can come from any plan, since any can be read."""
    cut: set[str] = set()
    for words in _texts(sent):
        if words == OUTLINE:
            raise tool_error(
                OUTLINE,
                "A workout you sent back is only an outline, without its exercises. Nothing was "
                "done. Read it in full first: get_plan with its `workout_id` and the `plan_id`.",
            )
        if not storable(words):
            raise tool_error("invalid_text", "A text has a character that cannot be stored.")
        if words.endswith("…") and len(words) - 1 in SHORTER:
            cut.add(words[:-1])
    if not cut:
        return
    # A few at a time: together the plans of a person can be big.
    documents = await call.db.stream_scalars(
        select(PlanRevision.snapshot)
        .join(Plan, Plan.current_revision_id == PlanRevision.id)
        .where(Plan.archived_at.is_(None))
        .execution_options(yield_per=5)
    )
    async for document in documents:
        for whole in _texts(document):
            if any(len(whole) > n + 1 and whole[:n] in cut for n in SHORTER):
                raise tool_error(
                    "text_shortened",
                    "A long text you sent back had been shortened for you, and ends in an "
                    "ellipsis. Nothing was done, because the rest of it would be lost. Leave that "
                    "field out.",
                )


def _check_size(sent: Any, before: int = 0) -> None:
    """`before`: a plan the person made may be larger than an agent's, as long as it does not
    grow."""
    if len(json.dumps(sent, ensure_ascii=False).encode()) > max(MOST_PLAN_BYTES, before):
        raise tool_error(
            "plan_too_large",
            f"That is too much: a plan or a change can have {MOST_PLAN_BYTES // 1000} KB. Nothing "
            "was done. Use shorter texts or fewer workouts.",
        )


def _completed(entity: Any, kind: str) -> Any:
    """A part of a plan with what may be left out filled in: ids, and the empty things that
    get_plan does not show but a plan has to have."""
    if not isinstance(entity, dict):
        return entity
    if kind == "item":
        kind = "group" if entity.get("type") == "group" else "exercise"
    full = dict(entity)
    if kind == "plan":
        full = _with_reasons(full)
    else:
        full.setdefault("id", str(uuid4()))
    if kind == "exercise":
        full.setdefault("sets", [])
    if kind in CHILDREN:
        key, child = CHILDREN[kind]
        if isinstance(full.get(key), list):
            full[key] = [_completed(inner, child) for inner in full[key]]
    return full


def _with_reasons(fields: dict[str, Any]) -> dict[str, Any]:
    swaps = fields.get("substitutions")
    if not isinstance(swaps, list):
        return fields
    filled = [{"reason": "", **swap} if isinstance(swap, dict) else swap for swap in swaps]
    return fields | {"substitutions": filled}


def _kind_of(entity: Any) -> str:
    """Which part of a plan this is, from the fields only that part has."""
    if not isinstance(entity, dict):
        return "set"
    if "type" in entity:
        return "item"
    marks = {"sections": "workout", "weekday": "workout", "items": "section"}
    return next((kind for mark, kind in marks.items() if mark in entity), "set")


def _completed_op(op: dict[str, Any]) -> dict[str, Any]:
    if "entity" in op:
        return op | {"entity": _completed(op["entity"], _kind_of(op["entity"]))}
    if op.get("id") == PLAN_ID and isinstance(op.get("fields"), dict):
        return op | {"fields": _with_reasons(op["fields"])}
    return op


def _problems(error: ValidationError, *, of_operations: bool = False) -> str:
    """What the models found wrong, and where. Never a value that was sent. The name of a field is
    said when it looks like one, so that a wrong one can be found."""
    found = []
    for problem in error.errors(include_url=False, include_input=False)[:MOST_NAMED]:
        place = [
            str(part) if isinstance(part, int) or re.fullmatch(r"[a-z_]{1,40}", part) else "?"
            for part in problem["loc"]
        ]
        if problem["type"] == "union_tag_invalid":
            message = f"Use one of these: {problem['ctx']['expected_tags']}"
        else:
            # What our own checks add after the colon is an id.
            message = problem["msg"].removeprefix("Value error, ").split(": ")[0]
        if of_operations and place:
            place[0] = f"Operation {int(place[0]) + 1}"
            found.append(f"{place[0]}: {'.'.join(place[1:])}: {message}")
        else:
            found.append(f"{'.'.join(place)}: {message}" if place else message)
    return "; ".join(found) + "."


async def _check_exercises(
    call: ToolContext, before: PlanDocument | None, after: PlanDocument
) -> None:
    """Every exercise that is new in the plan has to exist. One that was there stays, also when
    the person has deleted it since."""

    def used(doc: PlanDocument) -> set[str]:
        return slugs_in(doc) | {swap.use for swap in doc.substitutions}

    await must_exist(call.db, used(after) - (used(before) if before else set()))


# --- Shared by the tools --------------------------------------------------------------------


async def may_change(call: ToolContext, *, a_plan: bool = True) -> None:
    """The first step of every tool here. One change of a person's agents at a time, so what is
    counted or looked for stays true until the call is done."""
    await call.db.execute(select(UserSettings.user_id).with_for_update())
    if not a_plan:
        return
    made_today = await call.db.scalar(
        select(func.count()).where(
            PlanRevision.plan_id.in_(select(Plan.id)),
            PlanRevision.actor_kind == "agent",
            PlanRevision.created_at > func.now() - func.make_interval(0, 0, 0, 1),
        )
    )
    if (made_today or 0) >= MOST_CHANGES_A_DAY:
        raise _too_many_changes()


def _too_many_changes() -> AgentToolError:
    return tool_error(
        "too_many_changes",
        f"Agents have made {MOST_CHANGES_A_DAY} changes in 24 hours, which is the most there "
        "can be. Nothing was done. The person can still change the plan in the app.",
    )


def _actor(call: ToolContext) -> Actor:
    return Actor("agent", call.grant.client_name or "An agent")


async def _plan_to_change(call: ToolContext, plan_id: str, base_revision_id: str) -> Plan:
    """The plan, held until the call is done, if it is still the version the agent read."""
    plan = await find_plan(call.db, plan_id, for_update=True)
    if plan.current_revision_id != id_of(base_revision_id):
        raise tool_error(
            "stale_plan",
            "The plan has changed since you read it, so nothing was done. Read it again with "
            "get_plan and decide again. If you got no answer to an earlier call, your change may "
            "be in already: list_plan_changes shows it.",
        )
    return plan


async def _made(call: ToolContext, revision: PlanRevision) -> None:
    """For the person's activity and the security log: which revision, never what is in it."""
    call.plan_revision_id = revision.id
    await record(
        call.db,
        AuditAction.agent_plan_change,
        actor=call.grant.user_id,
        target=str(call.grant.connection_id),
        meta={"plan_id": str(revision.plan_id), "revision": str(revision.number)},
    )


_OP_HELP = {
    "unknown_id": "nothing in the plan has this id or parent_id. get_plan gives the ids; "
    'the plan itself is "plan", and it can only be updated',
    "duplicate_id": "an id in the new entity is taken. Leave the id out, and one is made",
    "wrong_parent_type": 'that cannot go there. A workout goes into "plan", a section into a '
    "workout, an exercise or group into a section, a set into an exercise, a member into a group",
    "index_out_of_range": "the index is past the end of the list. 0 is the first place",
    "invalid_fields": "a field is wrong",
    "invalid_document": "Together the operations break a rule of plans",
}


def _op_error(error: OpError) -> AgentToolError:
    help_ = _OP_HELP[error.code]
    if error.op_index is not None:
        help_ = f"Operation {error.op_index + 1}: {help_}"
    if isinstance(error.why, ValidationError):
        help_ += f". {_problems(error.why)}"
    elif error.why:
        help_ += f". An update of this can set: {', '.join(error.why)}. Parts inside it have ids "
        help_ += "and operations of their own."
    else:
        help_ += "."
    return tool_error(error.code, f"{help_} Nothing was done.")


class Predicted(BaseModel):
    predicted: list[PredictedWorkout] = Field(description="How long each workout takes now.")
    predicted_week_s: int = Field(description="All workouts of the plan together, in seconds.")


async def _predicted(call: ToolContext, doc: PlanDocument) -> tuple[dict[str, Any], str | None]:
    """The fields of `Predicted`, and what to say when not every workout fits."""
    prediction = await predict_plan(call.db, doc)
    times = [
        PredictedWorkout(workout_id=id_words(key), seconds=workout.total_s)
        for key, workout in prediction.workouts.items()
    ]
    kept = first_that_fit(times, LIST_BYTES // 2)
    cut = "The times of the last workouts are left out." if len(kept) < len(times) else None
    return {"predicted": kept, "predicted_week_s": prediction.week_total_s}, cut


async def _what_changed(call: ToolContext, revision: PlanRevision) -> list[UserText]:
    lines = [ChangeLine.model_validate(line) for line in revision.summary or []]
    return in_words(lines, await names_in(call.db, [lines]))


# --- Changing a plan ------------------------------------------------------------------------


class PlanChanged(Predicted):
    revision_id: UUID = Field(description="The plan as it is now. The base of your next change.")
    what_changed: list[UserText] = Field(
        description="Each thing in words. Tell the person. A very long line ends in an ellipsis."
    )
    cut: Cut


async def _change(
    call: ToolContext, plan: Plan, before: PlanDocument, ops: list[Op], reason: str
) -> PlanChanged:
    assert plan.current_revision_id is not None
    try:
        revision = await plans.change_plan(
            call.db,
            call.grant.user_id,
            plan.id,
            plan.current_revision_id,
            ops,
            actor=_actor(call),
            reason=reason,
        )
    except ApiError as refusal:
        if isinstance(refusal.__cause__, OpError):
            raise _op_error(refusal.__cause__) from None
        raise
    # What follows can still refuse: then the revision is not kept.
    after = plans.document_of(revision)
    if after == before:
        raise tool_error("nothing_changed", "The plan is like that already. Nothing was done.")
    was = len(json.dumps(before.model_dump(mode="json"), ensure_ascii=False).encode())
    _check_size(revision.snapshot, was)
    await _check_exercises(call, before, after)
    await _made(call, revision)
    times, cut = await _predicted(call, after)
    return PlanChanged(
        revision_id=revision.id,
        what_changed=await _what_changed(call, revision),
        cut=cut,
        **times,
    )


async def change_plan(
    plan_id: PlanId,
    base_revision_id: Base,
    ops: Annotated[
        list[Operation],
        Field(
            min_length=1,
            max_length=MOST_OPS,
            description="What to do, in order. All of it is done, or nothing. An `entity` has the "
            "same form as in the `document` of create_plan, and needs no `id`. The id of the plan "
            f'itself is "plan". {NO_HEALTH_IN_PLANS}',
        ),
    ],
    reason: Reason,
) -> PlanChanged:
    """Change a plan: add, update, delete or move any part of it. Get the person's yes first. It
    applies at once, and they can undo it in the app.

    Read the plan with get_plan before each change, and send only what should differ. To
    change a set, update that set: updating an exercise does not touch its sets. An update replaces
    each field it names whole, and leaves the others. Give new sets, exercises or workouts with
    insert. To put another exercise in the place of one, use swap_exercise.

    Send texts plain. A text or id you read as {"user_text": ...} may be sent back either way, and
    means the same. Never send back a text that was shortened (it ends in an ellipsis).
    """
    async with tool_call("change_plan", Scope.PLANS_WRITE) as call:
        await may_change(call)
        plan = await _plan_to_change(call, plan_id, base_revision_id)
        before = plans.document_of(await plans.current_revision(call.db, plan))
        sent = unmarked(ops)
        _check_size(sent)
        await _check_texts(call, sent)
        sent = [_completed_op(op) for op in sent]
        _check_size(sent)
        try:
            wanted = OpList.validate_python(sent)
        except ValidationError as error:
            raise tool_error(
                "invalid_ops", f"{_problems(error, of_operations=True)} Nothing was done."
            ) from None
        return await _change(call, plan, before, wanted, reason)


def _swap_ops(doc: PlanDocument, item_id: str, slug: str) -> list[Op]:
    """As in the app (`swapExercise` in `ops.ts`): everything stays but the weight, which was for
    the other lift."""
    for item in (item for w in doc.workouts for section in w.sections for item in section.items):
        if isinstance(item, ExerciseItem):
            if item.id == item_id:
                _check_other(item.exercise, slug)
                return [
                    UpdateOp(id=item.id, fields={"exercise": slug}),
                    *(UpdateOp(id=s.id, fields={"weight_kg": None}) for s in item.sets),
                ]
            continue
        for member in item.members:
            if member.id == item_id:
                _check_other(member.exercise, slug)
                return [UpdateOp(id=member.id, fields={"exercise": slug, "weight_kg": None})]
    raise tool_error(
        "item_not_found",
        "The plan has no exercise with this item_id. Use the `id` that stands next to `exercise` "
        "in the document of get_plan.",
    )


def _check_other(now: str, wanted: str) -> None:
    if now == wanted:
        raise tool_error("nothing_changed", "That exercise is there already. Nothing was done.")


async def swap_exercise(
    plan_id: PlanId,
    base_revision_id: Base,
    item_id: Annotated[
        Text,
        Field(
            max_length=64,
            description="The `id` next to `exercise` in the plan, also inside a superset.",
        ),
    ],
    new_slug: Annotated[
        Text, Field(max_length=200, description="From search_exercises or get_exercise's swaps.")
    ],
    reason: Reason,
) -> PlanChanged:
    """Put another exercise in the place of one in the plan. Get the person's yes first.

    Sets, reps, rest and notes stay. The planned weights are taken away, because they were for the
    other exercise: to plan new ones, update the sets with change_plan. Only this one place in the
    plan changes, not the same exercise on other days.
    """
    async with tool_call("swap_exercise", Scope.PLANS_WRITE) as call:
        await may_change(call)
        plan = await _plan_to_change(call, plan_id, base_revision_id)
        before = plans.document_of(await plans.current_revision(call.db, plan))
        try:
            slug = (await find_exercise(call.db, slug_to_find(new_slug))).slug
        except ApiError:
            raise no_such_exercise() from None
        return await _change(call, plan, before, _swap_ops(before, item_id, slug), reason)


# --- Undoing --------------------------------------------------------------------------------


class PlanUndone(BaseModel):
    done: bool = Field(description="False: nothing was changed, and `next` says how to go on.")
    revision_id: UUID | None = Field(
        default=None, exclude_if=lambda value: value is None, description="The plan as it is now."
    )
    what_changed: list[UserText] = Field(
        default=[], exclude_if=lambda value: not value, description="Each thing in words."
    )
    changed_again: list[PlanChange] = Field(
        default=[],
        exclude_if=lambda value: not value,
        description="Later changes of the same things, newest first.",
    )
    next: str | None = Field(default=None, exclude_if=lambda value: value is None)


_ASK_WHICH = (
    "Later changes touched the same things, so nothing was done. Tell the person which, ask what "
    'they want, and call again with a mode. "only_this" undoes what was not changed again since. '
    '"restore_before" puts the whole plan back as it was before that change, and so takes back '
    "every later change too."
)
_UNDO_HELP = {
    "revision_not_found": "This plan has no change with this revision_id. list_plan_changes gives "
    "them.",
    "cannot_undo_creation": "This is the plan as it was made, not a change. Nothing was done.",
    "nothing_to_undo": "All that this change did is gone or was changed again since. Nothing was "
    "done.",
}


async def undo_plan_change(
    plan_id: PlanId,
    base_revision_id: Base,
    revision_id: Annotated[
        Text, Field(max_length=64, description="The change to undo, from list_plan_changes.")
    ],
    reason: Reason,
    mode: Annotated[
        Literal["only_this", "restore_before"] | None,
        Field(
            description="Leave it out at first. Needed only when later changes touched the same "
            "things: then the answer lists them and explains the two modes."
        ),
    ] = None,
) -> PlanUndone:
    """Undo one change of a plan, whoever made it. Get the person's yes first. The undo is a change
    of its own, so it can be undone too.

    When later changes touched the same things, nothing is done and `done` is false: the answer
    lists those changes, for the person to decide.
    """
    async with tool_call("undo_plan_change", Scope.PLANS_WRITE) as call:
        await may_change(call)
        plan = await _plan_to_change(call, plan_id, base_revision_id)
        before = plans.document_of(await plans.current_revision(call.db, plan))
        target = id_of(revision_id)
        try:
            if target is None:
                raise ApiError("revision_not_found", 404)
            again = await plans.changed_again(call.db, plan.id, target)
            if again and mode is None:
                return await _undo_question(call, plan, again)
            revision = await plans.undo_revision(
                call.db,
                call.grant.user_id,
                plan.id,
                target,
                mode or "only_this",
                actor=_actor(call),
                reason=reason,
            )
            if plans.document_of(revision) == before:
                raise tool_error(
                    "nothing_changed", "The plan is like that already. Nothing was done."
                )
        except ApiError as refusal:
            if refusal.code in _UNDO_HELP:
                raise tool_error(refusal.code, _UNDO_HELP[refusal.code]) from None
            if isinstance(refusal.__cause__, OpError):
                raise tool_error(
                    "cannot_undo",
                    "The plan has changed too much to undo only this. Nothing was done. Change it "
                    'with change_plan, or ask the person whether to use the mode "restore_before", '
                    "which takes back every later change too.",
                ) from None
            raise
        await _made(call, revision)
        return PlanUndone(
            done=True,
            revision_id=revision.id,
            what_changed=await _what_changed(call, revision),
        )


async def _undo_question(call: ToolContext, plan: Plan, again: dict[int, set[str]]) -> PlanUndone:
    newest = sorted(again, reverse=True)[:20]
    later = (await plans.list_revisions(call.db, plan.id, numbers=newest))[::-1]
    names = await names_in(call.db, [revision.summary for revision in later])
    zone = ZoneInfo((await settings_of(call.db)).timezone)
    shown = first_that_fit(plan_change(revision, zone, names) for revision in later)
    return PlanUndone(done=False, changed_again=shown, next=_ASK_WHICH)


# --- A new plan -----------------------------------------------------------------------------


class NamedPlan(BaseModel):
    plan_id: UUID
    name: UserText


class PlanMade(Predicted):
    plan_id: UUID
    revision_id: UUID = Field(description="Which version of the plan this is.")
    active: bool = Field(description="Whether the person follows this plan now.")
    already_there: bool = Field(
        description="True: they had this very plan, so nothing was done. If it is not active and "
        "they want to follow it, call follow_plan."
    )
    no_longer_followed: NamedPlan | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="The plan this one took the place of. It is kept. Tell the person.",
    )
    cut: Cut


def _without_ids(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _without_ids(inner) for key, inner in value.items() if key != "id"}
    return [_without_ids(inner) for inner in value] if isinstance(value, list) else value


async def _same_plan(call: ToolContext, doc: PlanDocument) -> tuple[Plan, PlanRevision] | None:
    """A plan of the person with the same content: most likely this call was made before, and its
    answer got lost. Ids do not count, since each call makes new ones."""
    rows = await call.db.execute(
        select(Plan, PlanRevision)
        .join(PlanRevision, PlanRevision.id == Plan.current_revision_id)
        .where(Plan.archived_at.is_(None), PlanRevision.snapshot["name"].astext == doc.name)
        .order_by(Plan.created_at.desc())
    )
    wanted = _without_ids(doc.model_dump())
    for plan, revision in rows:
        if _without_ids(plans.document_of(revision).model_dump()) == wanted:
            return plan, revision
    return None


async def create_plan(
    document: Document,
    reason: Reason,
    make_active: Annotated[
        bool,
        Field(
            description="True: the person follows this plan from now on, and it replaces the one "
            "they follow. Only when they said yes to that: ask when you ask whether to save it."
        ),
    ] = False,
) -> PlanMade:
    """Make a new plan next to those the person has. To change the plan they follow, use
    change_plan instead: small changes keep its history.

    First get to know the person: get_coaching_guide says how. Read it before you ask or propose
    anything, unless you have it already.

    Nothing else changes, unless `make_active` is true: then the new plan replaces the one the
    person follows. The old one is kept, and they can go back to it in the app. Without it they
    find the new plan in the app under Plan, and you can read and change it with its `plan_id`.
    If they want to follow it later, call follow_plan. The same plan is not made twice, and one
    that is there already is not made the active one.

    Look up every exercise first: only slugs that exist are taken. Send texts plain. One you read
    as {"user_text": ...} may be sent back either way, and means the same. If get_plan gave
    `cut`, its document is not whole, so do not copy it.
    """
    async with tool_call("create_plan", Scope.PLANS_WRITE) as call:
        await may_change(call)
        await plans.lock_plans(call.db)  # so that what is read below stays true
        followed = await plans.active_plan(call.db)
        current = await plans.current_revision(call.db, followed) if followed else None
        sent = unmarked(document)
        _check_size(sent)
        await _check_texts(call, sent)
        try:
            doc = PlanDocument.model_validate(_completed(sent, "plan"))
        except ValidationError as error:
            raise tool_error("invalid_plan", f"{_problems(error)} Nothing was done.") from None
        _check_size(doc.model_dump(mode="json"))
        await _check_exercises(call, None, doc)

        same = await _same_plan(call, doc)
        if same:
            plan, revision = same
        else:
            count = await call.db.scalar(
                select(func.count()).select_from(Plan).where(Plan.archived_at.is_(None))
            )
            if (count or 0) >= MOST_PLANS:
                raise tool_error(
                    "too_many_plans",
                    f"The person has {MOST_PLANS} plans, which is the most an agent can add to. "
                    "They can delete some in the app.",
                )
            plan = await plans.create_plan(
                call.db, call.grant.user_id, doc, actor=_actor(call), reason=reason
            )
            revision = await plans.current_revision(call.db, plan)
        replaced = None
        if not same:
            # Only a plan made just now. One that was there the person may have left on purpose,
            # and this may be an old call that is sent again.
            if make_active:
                await plans.activate(call.db, plan.id, call.at)
                replaced = followed
            await _made(call, revision)
        times, cut = await _predicted(call, doc if not same else plans.document_of(revision))
        return PlanMade(
            plan_id=plan.id,
            revision_id=revision.id,
            active=plan.is_active,
            already_there=same is not None,
            no_longer_followed=NamedPlan(plan_id=replaced.id, name=marked(current.snapshot["name"]))
            if replaced and current
            else None,
            cut=cut,
            **times,
        )


# --- The plan they follow -------------------------------------------------------------------

NO_PLAN = "none"


class PlanFollowed(BaseModel):
    plan_id: UUID = Field(description="The plan the person follows now.")
    name: UserText
    already_followed: bool = Field(
        description="True: they followed this plan before the call, so nothing was done."
    )
    no_longer_followed: NamedPlan | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="The plan this one took the place of. It is kept. Tell the person.",
    )


async def _named(call: ToolContext, plan: Plan) -> NamedPlan:
    revision = await plans.current_revision(call.db, plan)
    return NamedPlan(plan_id=plan.id, name=marked(revision.snapshot["name"]))


async def follow_plan(
    plan_id: PlanId,
    instead_of: Annotated[
        Text,
        Field(
            max_length=64,
            description="The `active_plan_id` of get_profile as you read it, or "
            f'"{NO_PLAN}" when there was none. If they follow another plan by now, nothing is '
            "done.",
        ),
    ],
) -> PlanFollowed:
    """Make a plan the person has already the one they follow: the plan they train by, which Today
    shows. Get their yes first. A clear request that names the plan is one.

    It replaces the plan they follow now, which is kept: they can go back to it. No plan is
    changed. For a plan you are about to make, use `make_active` of create_plan.
    """
    async with tool_call("follow_plan", Scope.PLANS_WRITE) as call:
        await may_change(call, a_plan=False)
        await plans.lock_plans(call.db)  # so that what is read below stays true
        wanted = await find_plan(call.db, plan_id)
        followed = await plans.active_plan(call.db)
        name = (await _named(call, wanted)).name
        # First, so that the same call sent again gets an answer and not an error.
        if followed and followed.id == wanted.id:
            return PlanFollowed(plan_id=wanted.id, name=name, already_followed=True)
        expected = None if instead_of == NO_PLAN else id_of(instead_of)
        unreadable = expected is None and instead_of != NO_PLAN
        if unreadable or expected != (followed.id if followed else None):
            raise tool_error(
                "other_plan_followed",
                "The person follows another plan than the one you named in `instead_of`, or none. "
                "Nothing was done. Read get_profile again, and ask them if this is not what they "
                "told you.",
            )
        action, person = AuditAction.agent_plan_change, call.grant.user_id
        # Each stays in the security log for good, and makes no revision that could be counted.
        if await times_today(call.db, action, person) >= MOST_CHANGES_A_DAY:
            raise _too_many_changes()
        replaced = await _named(call, followed) if followed else None
        await plans.activate(call.db, wanted.id, call.at)
        await record(
            call.db,
            action,
            actor=person,
            target=str(call.grant.connection_id),
            meta={"plan_id": str(wanted.id), "followed": "yes"},
        )
        return PlanFollowed(
            plan_id=wanted.id, name=name, already_followed=False, no_longer_followed=replaced
        )


# --- A private exercise ---------------------------------------------------------------------


class ExerciseMade(BaseModel):
    slug: str = Field(description="The name the other tools take.")
    name: UserText


async def _known(
    call: ToolContext, kind: Literal["muscle", "equipment"], wanted: list[str]
) -> list[str]:
    """In the words of the library, as the app's form offers them, each once."""
    found = [(await known_values(call.db, kind, value))[-1] for value in wanted]
    return list(dict.fromkeys(found))


async def _check_new(call: ToolContext, name: str, not_the_same_as: list[str]) -> None:
    lang = await locale_of(call.db)
    hits = await search(
        call.db, q=name, muscles=[], equipment=[], pattern=None, lang=lang, limit=SIMILAR
    )
    if {hit.slug for hit in hits} <= set(not_the_same_as):
        return
    raise tool_error(
        "similar_exists",
        f"The person can already use exercises like this: {', '.join(hit.slug for hit in hits)}. "
        "Nothing was made. Look at them with get_exercise, and use one if it is the same. If none "
        "is, call again with all of these slugs in not_the_same_as.",
    )


async def create_exercise(
    name: Annotated[Words, Field(min_length=1, max_length=120, description="In English.")],
    equipment: Annotated[ShortText, Field(description='One kind, such as "dumbbell".')],
    body_region: Annotated[BodyRegion, Field(description="Which part of the body does the work.")],
    measure: Annotated[
        Measure,
        Field(description="What a set of it counts: weight and reps, only reps, time and so on."),
    ],
    primary_muscles: Annotated[
        list[ShortText],
        Field(min_length=1, max_length=10, description='Such as ["chest"].'),
    ],
    reason: ReasonNotKept,
    secondary_muscles: Annotated[
        list[ShortText], Field(max_length=10, description="Muscles that help.")
    ] = [],  # noqa: B006 - never changed
    one_sided: Annotated[bool, Field(description="Done one side at a time.")] = False,
    other_names: Annotated[
        list[ShortText], Field(max_length=30, description="What else people call it.")
    ] = [],  # noqa: B006
    instructions: Annotated[
        list[ShortText], Field(max_length=30, description="How to do it, a step in each.")
    ] = [],  # noqa: B006
    cues: Annotated[
        list[ShortText], Field(max_length=30, description="Short things to watch for.")
    ] = [],  # noqa: B006
    not_the_same_as: Annotated[
        list[ShortText],
        Field(
            max_length=50,
            description="Slugs from a `similar_exists` error, once you know that none of them is "
            "this exercise.",
        ),
    ] = [],  # noqa: B006
) -> ExerciseMade:
    """Add an exercise that is not in the library, for this person only. Search for it first, also
    under other names. When something close exists, nothing is made and the error names it.

    The person sees it among their exercises and can change or delete it. The reason is not kept
    with the exercise, so tell them yourself what you added and why.
    """
    async with tool_call("create_exercise", Scope.PLANS_WRITE) as call:
        await may_change(call, a_plan=False)
        body = ExerciseIn(
            name=name.strip(),
            equipment=(await _known(call, "equipment", [equipment]))[0],
            body_region=body_region,
            measure=measure,
            is_unilateral=one_sided,
            primary_muscles=await _known(call, "muscle", primary_muscles),
            secondary_muscles=await _known(call, "muscle", secondary_muscles),
            aliases=other_names,
            instructions=instructions,
            cues=cues,
        )
        await _check_new(call, body.name, not_the_same_as)
        own = select(func.count()).where(Exercise.user_id == call.grant.user_id)
        if (await call.db.scalar(own) or 0) >= MOST_EXERCISES:
            raise tool_error(
                "too_many_exercises",
                f"The person has {MOST_EXERCISES} exercises of their own, which is the most an "
                "agent can add to. They can delete some in the app.",
            )
        made = await make_exercise(call.db, call.grant.user_id, body)
        return ExerciseMade(slug=made.slug, name=marked(body.name))


def add_plan_tools(server: MCPServer[Any]) -> None:
    # Sent again, a call does nothing more: see the top of this file.
    changes = ToolAnnotations(
        read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
    )
    for tool in (create_plan, change_plan, swap_exercise, undo_plan_change, follow_plan):
        server.tool(annotations=changes)(tool)
    server.tool(annotations=changes.model_copy(update={"destructive_hint": False}))(create_exercise)
