"""Plans and their history: every change is a new revision, and undo is one too (spec §9.2).

A revision stores the ops it applied, their inverse, the ids they touched and the document
after them. The plan points at its newest revision. Nothing here ever edits an old revision.

Every function runs in the caller's `user_db` transaction, so row-level security limits it to
the caller's own plans: another user's plan id is simply not found (404, never 403).

The caller may choose the id of the revision a request makes. When the answer to a request is
lost, the app sends it again with the same id: a revision that is there already is not made again.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.errors import ApiError
from gymtracker.plans.document import PlanDocument
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.plans.ops import (
    AppliedOps,
    Op,
    OpError,
    OpList,
    apply_ops,
    changed_fields,
    replace_document_ops,
    trim_inverse_for_undo,
)

UndoMode = Literal["only_this", "restore_before"]


@dataclass(frozen=True)
class Actor:
    """Who made a change: the user, a named agent connection (stage 2), or the system."""

    kind: Literal["user", "agent", "system"]
    label: str


YOU = Actor("user", "You")


class RevisionSummary(BaseModel):
    id: UUID
    number: int
    created_at: datetime
    actor_kind: str
    actor_label: str
    reason: str | None
    undoes_revision_id: UUID | None
    touched_ids: list[str]  # ids the change touched, so the history can say what changed


# --- Reading ------------------------------------------------------------------------------


async def get_plan(db: AsyncSession, plan_id: UUID, *, for_update: bool = False) -> Plan:
    """The caller's plan, or 404. `for_update` locks it, so two edits of one plan queue up."""
    query = select(Plan).where(Plan.id == plan_id)
    if for_update:
        query = query.with_for_update()
    plan = await db.scalar(query)
    if plan is None:
        raise ApiError("plan_not_found", 404)
    return plan


async def active_plan(db: AsyncSession) -> Plan | None:
    """The plan the caller follows. Never an archived one: archiving ends following it."""
    return await db.scalar(select(Plan).where(Plan.is_active))


async def current_revision(db: AsyncSession, plan: Plan) -> PlanRevision:
    assert plan.current_revision_id is not None  # set when the plan is created
    return await db.get_one(PlanRevision, plan.current_revision_id)


def document_of(revision: PlanRevision) -> PlanDocument:
    return PlanDocument.model_validate(revision.snapshot)


async def list_revisions(
    db: AsyncSession, plan_id: UUID, *, newest: int | None = None, before: int | None = None
) -> list[RevisionSummary]:
    """Oldest first. `newest` keeps only that many of the latest, `before` those with a lower
    number."""
    # Not the documents each revision holds: a long history of them is big.
    columns = [getattr(PlanRevision, name) for name in RevisionSummary.model_fields]
    query = select(*columns).where(PlanRevision.plan_id == plan_id)
    if before is not None:
        query = query.where(PlanRevision.number < before)
    rows = (await db.execute(query.order_by(PlanRevision.number.desc()).limit(newest))).all()
    return [RevisionSummary.model_validate(row, from_attributes=True) for row in reversed(rows)]


async def conflicts(db: AsyncSession, plan_id: UUID, revision_id: UUID) -> list[str]:
    """Ids that revision changed and a later revision changed again, or put something into
    (spec §9.2). These are what "undo only this" leaves as they are now."""
    revision = await _revision_of(db, plan_id, revision_id)
    later = await _later_revisions(db, revision)
    later_ids: set[str] = set(changed_fields(op for row in later for op in _ops(row.ops)))
    for row in later:
        later_ids.update(row.touched_ids)  # includes children deleted with their parent
    return sorted(set(revision.touched_ids) & later_ids)


# --- Changing -----------------------------------------------------------------------------


async def create_plan(
    db: AsyncSession, user_id: UUID, doc: PlanDocument, *, actor: Actor, reason: str | None = None
) -> Plan:
    """A new, inactive plan whose revision 1 holds `doc` (with no ops: nothing to undo)."""
    plan = Plan(user_id=user_id)
    db.add(plan)
    await db.flush()
    revision = PlanRevision(
        plan_id=plan.id,
        user_id=user_id,
        number=1,
        actor_kind=actor.kind,
        actor_label=actor.label,
        reason=reason,
        ops=[],
        inverse_ops=[],
        touched_ids=[],
        snapshot=doc.model_dump(mode="json"),
    )
    db.add(revision)
    await db.flush()
    plan.current_revision_id = revision.id
    await db.flush()
    return plan


async def change_plan(
    db: AsyncSession,
    user_id: UUID,
    plan_id: UUID,
    base_revision_id: UUID,
    ops: list[Op],
    *,
    actor: Actor,
    reason: str | None,
    revision_id: UUID | None = None,
) -> PlanRevision:
    """Apply `ops` as a new revision. `base_revision_id` is the revision the caller edited; if
    the plan has moved on since, nothing is applied and the caller gets 409 `plan_changed`.
    Sent again with the same `revision_id`, it is made once."""
    plan = await _editable_plan(db, plan_id)
    if made := await _made_before(db, plan, revision_id):
        return made
    if plan.current_revision_id != base_revision_id:
        raise ApiError("plan_changed", 409, {"current_revision_id": str(plan.current_revision_id)})
    current = await current_revision(db, plan)
    applied = _apply(document_of(current), ops)
    return await _add_revision(
        db,
        user_id,
        plan,
        current,
        ops,
        applied,
        actor=actor,
        reason=reason,
        undoes=None,
        revision_id=revision_id,
    )


async def undo_revision(
    db: AsyncSession,
    user_id: UUID,
    plan_id: UUID,
    revision_id: UUID,
    mode: UndoMode,
    *,
    actor: Actor,
    new_revision_id: UUID | None = None,
) -> PlanRevision:
    """Undo one revision, recorded as a new revision (history is never rewritten).

    only_this:      apply the revision's inverse to today's plan, keeping later changes. Where
                    a later revision changed the same field, its newer value stays.
    restore_before: put the plan back exactly as it was before that revision.

    Sent again with the same `new_revision_id`, it is made once.
    """
    plan = await _editable_plan(db, plan_id)
    if made := await _made_before(db, plan, new_revision_id):
        return made
    target = await _revision_of(db, plan.id, revision_id)
    if target.number == 1:
        raise ApiError("cannot_undo_creation", 409)
    current = await current_revision(db, plan)
    doc = document_of(current)

    try:
        if mode == "only_this":
            later_ops = [
                op for later in await _later_revisions(db, target) for op in _ops(later.ops)
            ]
            ops = trim_inverse_for_undo(
                doc,
                _ops(target.inverse_ops),
                changed_fields(later_ops),
                _ops(target.ops),
            )
            if not ops:
                # Everything it changed is gone or was changed again later: nothing to record.
                raise ApiError("nothing_to_undo", 409)
        else:
            before = await db.scalar(
                select(PlanRevision).where(
                    PlanRevision.plan_id == plan.id, PlanRevision.number == target.number - 1
                )
            )
            assert before is not None  # numbers run 1, 2, 3, ... without gaps
            ops = replace_document_ops(doc, document_of(before))
    except OpError as error:
        raise _op_error(error) from None

    applied = _apply(doc, ops)
    revision = await _add_revision(
        db,
        user_id,
        plan,
        current,
        ops,
        applied,
        actor=actor,
        reason=None,
        undoes=target.id,
        revision_id=new_revision_id,
    )
    # Which plan and which revision only: never plan content.
    await record(
        db,
        AuditAction.plan_reverted,
        actor=user_id,
        meta={"plan_id": str(plan.id), "revision": str(target.number)},
    )
    return revision


async def activate(db: AsyncSession, plan_id: UUID, at: datetime) -> Plan:
    """Make this the user's one active plan. The partial unique index backs this up.

    Starting a plan stamps `followed_since`; activating one that already is active keeps it."""
    # Lock all of the user's plans (row-level security limits this to theirs), always in the
    # same order, so two activations at once queue up instead of both clearing and both setting.
    await db.execute(select(Plan.id).order_by(Plan.id).with_for_update())
    plan = await _editable_plan(db, plan_id)
    # Clear the others first: the unique index is checked row by row.
    await db.execute(
        update(Plan)
        .where(Plan.user_id == plan.user_id, Plan.id != plan.id, Plan.is_active)
        .values(is_active=False)
    )
    if not plan.is_active:
        plan.followed_since = at
    plan.is_active = True
    await db.flush()
    return plan


async def archive(db: AsyncSession, plan_id: UUID, at: datetime) -> None:
    """Hide the plan from the list and stop it being active. Its history stays readable."""
    plan = await get_plan(db, plan_id, for_update=True)
    if plan.archived_at is None:
        plan.archived_at = at
        plan.is_active = False
        await db.flush()


# --- Helpers ------------------------------------------------------------------------------


async def _editable_plan(db: AsyncSession, plan_id: UUID) -> Plan:
    plan = await get_plan(db, plan_id, for_update=True)
    if plan.archived_at is not None:
        raise ApiError("plan_archived", 409)
    return plan


async def _revision_of(db: AsyncSession, plan_id: UUID, revision_id: UUID) -> PlanRevision:
    revision = await db.scalar(
        select(PlanRevision).where(PlanRevision.id == revision_id, PlanRevision.plan_id == plan_id)
    )
    if revision is None:
        raise ApiError("revision_not_found", 404)
    return revision


async def _made_before(
    db: AsyncSession, plan: Plan, revision_id: UUID | None
) -> PlanRevision | None:
    """The revision this request made when it was sent the first time. The plan is locked, so a
    first one still being worked on is finished before this looks."""
    if revision_id is None:
        return None
    return await db.scalar(
        select(PlanRevision).where(PlanRevision.id == revision_id, PlanRevision.plan_id == plan.id)
    )


async def _later_revisions(db: AsyncSession, revision: PlanRevision) -> list[PlanRevision]:
    rows = await db.scalars(
        select(PlanRevision)
        .where(PlanRevision.plan_id == revision.plan_id, PlanRevision.number > revision.number)
        .order_by(PlanRevision.number)
    )
    return list(rows)


def _ops(stored: list[dict[str, Any]]) -> list[Op]:
    return OpList.validate_python(stored)


def _op_error(error: OpError) -> ApiError:
    detail = None if error.op_index is None else {"op_index": error.op_index}
    return ApiError(error.code, 422, detail)


def _apply(doc: PlanDocument, ops: list[Op]) -> AppliedOps:
    try:
        return apply_ops(doc, ops)
    except OpError as error:
        raise _op_error(error) from None


async def _add_revision(
    db: AsyncSession,
    user_id: UUID,
    plan: Plan,
    current: PlanRevision,
    ops: list[Op],
    applied: AppliedOps,
    *,
    actor: Actor,
    reason: str | None,
    undoes: UUID | None,
    revision_id: UUID | None,
) -> PlanRevision:
    revision = PlanRevision(
        id=revision_id or uuid4(),
        plan_id=plan.id,
        user_id=user_id,
        number=current.number + 1,  # the plan is locked, so the current revision is the newest
        actor_kind=actor.kind,
        actor_label=actor.label,
        reason=reason,
        ops=OpList.dump_python(ops, mode="json"),
        inverse_ops=OpList.dump_python(applied.inverse, mode="json"),
        touched_ids=sorted(applied.touched),
        snapshot=applied.doc.model_dump(mode="json"),
        undoes_revision_id=undoes,
    )
    db.add(revision)
    try:
        await db.flush()
    except IntegrityError:
        # A chosen id that a revision of another plan has. (The number cannot be taken: the plan
        # is locked.) The error ends the request, and with it the transaction.
        raise ApiError("revision_id_taken", 409) from None
    plan.current_revision_id = revision.id
    await db.flush()
    return revision
