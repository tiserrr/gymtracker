"""Plan routes: create, read, edit with ops, history, undo, activate and archive.

Every route goes through `service.py` inside the caller's row-level-security transaction, so a
plan or revision id of another user is 404, never 403.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Self
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep
from gymtracker.plans import service
from gymtracker.plans.changes import MOST_UNSEEN, AgentChange, unseen_changes, unseen_ids
from gymtracker.plans.document import PlanDocument
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.plans.ops import MOST_OPS, Op
from gymtracker.plans.prediction import PlanPrediction, predict_plan
from gymtracker.plans.service import LONGEST_REASON, YOU, AsItWas, RevisionSummary, UndoMode
from gymtracker.users.export import register_exporter
from gymtracker.workouts.models import WorkoutSession

router = APIRouter(prefix="/plans", tags=["plans"])


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PlanIn(_In):
    document: PlanDocument


class PlanImport(PlanIn):
    sample: bool = False  # the sample plan of the app, which an agent must not take for a choice


class PlanChange(_In):
    base_revision_id: UUID
    ops: Annotated[list[Op], Field(min_length=1, max_length=MOST_OPS)]
    reason: Annotated[str | None, Field(max_length=LONGEST_REASON)] = None
    # The id the new revision gets. Sent again with it, a change whose answer was lost is made once.
    revision_id: UUID | None = None


RevisionIds = Annotated[list[UUID], Field(min_length=1, max_length=MOST_UNSEEN)]


class UndoIn(_In):
    mode: UndoMode
    revision_id: UUID | None = None  # as in PlanChange
    # Agents' later changes the person was shown, which "restore before" takes back as well.
    seen: RevisionIds | None = None

    @model_validator(mode="after")
    def _seen_are_taken_back(self) -> Self:
        if self.seen is not None and self.mode != "restore_before":
            raise ValueError("only this change is undone, so no other can be marked seen")
        return self


class SeenIn(_In):
    revision_ids: RevisionIds


class PlanOut(BaseModel):
    id: UUID
    is_active: bool
    revision_id: UUID
    document: PlanDocument
    prediction: PlanPrediction
    followed_since: datetime | None  # when it last became the active one
    workouts_done: int  # finished workouts of this plan
    # Agents' changes the person has not looked at yet, the newest first. With their number a
    # screen can keep room for the line about them, and ask for nothing when there are none.
    unseen_agent_changes: list[UUID]


class UndoneOut(PlanOut):
    as_it_was: AsItWas | None  # None: later changes are still in place there


@dataclass(frozen=True)
class _About:
    """What is asked for all plans of the list at once."""

    done: dict[UUID, int]
    unseen: dict[UUID, list[UUID]]


async def _about(db: AsyncSession, plan_ids: list[UUID]) -> _About:
    return _About(await _workouts_done(db, plan_ids), await unseen_ids(db, plan_ids))


async def _workouts_done(db: AsyncSession, plan_ids: list[UUID]) -> dict[UUID, int]:
    """Finished sessions per plan, for all of them at once. A plan with none is left out."""
    rows = await db.execute(
        select(WorkoutSession.plan_id, func.count())
        .where(WorkoutSession.plan_id.in_(plan_ids), WorkoutSession.status == "finished")
        .group_by(WorkoutSession.plan_id)
    )
    return {plan_id: count for plan_id, count in rows if plan_id is not None}


async def _out(db: AsyncSession, plan: Plan, about: _About | None = None) -> PlanOut:
    if about is None:
        about = await _about(db, [plan.id])
    revision = await service.current_revision(db, plan)
    doc = service.document_of(revision)
    return PlanOut(
        id=plan.id,
        is_active=plan.is_active,
        revision_id=revision.id,
        document=doc,
        prediction=await predict_plan(db, doc),
        followed_since=plan.followed_since,
        workouts_done=about.done.get(plan.id, 0),
        unseen_agent_changes=about.unseen.get(plan.id, []),
    )


@router.get("")
async def list_plans(db: DbDep) -> list[PlanOut]:
    plans = (
        await db.scalars(
            select(Plan).where(Plan.archived_at.is_(None)).order_by(Plan.created_at, Plan.id)
        )
    ).all()
    about = await _about(db, [plan.id for plan in plans])
    return [await _out(db, plan, about) for plan in plans]


@router.post("", status_code=201)
async def create_plan(body: PlanIn, db: DbDep, current: CurrentUserDep) -> PlanOut:
    plan = await service.create_plan(db, current.id, body.document, actor=YOU)
    return await _out(db, plan)


@router.post("/import", status_code=201)
async def import_plan(body: PlanImport, db: DbDep, current: CurrentUserDep) -> PlanOut:
    """Create a plan from a whole document made elsewhere (the reference fixture, or in stage 2
    the owner's private plan). The document is validated exactly like an editor's."""
    plan = await service.create_plan(db, current.id, body.document, actor=YOU, sample=body.sample)
    return await _out(db, plan)


@router.get("/{plan_id}")
async def get_plan(plan_id: UUID, db: DbDep) -> PlanOut:
    return await _out(db, await service.get_plan(db, plan_id))


@router.patch("/{plan_id}")
async def change_plan(
    plan_id: UUID, body: PlanChange, db: DbDep, current: CurrentUserDep
) -> PlanOut:
    await service.change_plan(
        db,
        current.id,
        plan_id,
        body.base_revision_id,
        body.ops,
        actor=YOU,
        reason=body.reason,
        revision_id=body.revision_id,
    )
    return await _out(db, await service.get_plan(db, plan_id))


@router.post("/{plan_id}/activate")
async def activate_plan(plan_id: UUID, db: DbDep, at: NowDep) -> PlanOut:
    return await _out(db, await service.activate(db, plan_id, at))


@router.delete("/{plan_id}", status_code=204, response_class=Response)
async def archive_plan(plan_id: UUID, db: DbDep, at: NowDep) -> Response:
    await service.archive(db, plan_id, at)
    return Response(status_code=204)


@router.get("/{plan_id}/revisions")
async def list_revisions(plan_id: UUID, db: DbDep) -> list[RevisionSummary]:
    await service.get_plan(db, plan_id)  # 404 for a plan that is not the caller's
    return await service.list_revisions(db, plan_id)


@router.get("/{plan_id}/unseen-agent-changes")
async def unseen_agent_changes(plan_id: UUID, db: DbDep) -> list[AgentChange]:
    """What agents changed and the person has not looked at yet. Newest first."""
    await service.get_plan(db, plan_id)
    return await unseen_changes(db, plan_id)


@router.post("/{plan_id}/revisions/seen", status_code=204, response_class=Response)
async def mark_revisions_seen(plan_id: UUID, body: SeenIn, db: DbDep, at: NowDep) -> Response:
    """Those that were on the screen, by name: one that arrived meanwhile stays unseen."""
    await service.get_plan(db, plan_id)
    await service.mark_seen(db, plan_id, body.revision_ids, at)
    return Response(status_code=204)


@router.get("/{plan_id}/revisions/{revision_id}/conflicts")
async def revision_conflicts(plan_id: UUID, revision_id: UUID, db: DbDep) -> list[str]:
    await service.get_plan(db, plan_id)
    return await service.conflicts(db, plan_id, revision_id)


@router.post("/{plan_id}/revisions/{revision_id}/undo")
async def undo_revision(
    plan_id: UUID, revision_id: UUID, body: UndoIn, db: DbDep, current: CurrentUserDep, at: NowDep
) -> UndoneOut:
    await service.undo_revision(
        db,
        current.id,
        plan_id,
        revision_id,
        body.mode,
        actor=YOU,
        new_revision_id=body.revision_id,
        seen_at=at,
        seen=body.seen or (),
    )
    plan = await service.get_plan(db, plan_id)
    out = await _out(db, plan)
    as_it_was = await service.as_it_was(db, plan, revision_id)
    return UndoneOut(**dict(out), as_it_was=as_it_was)


async def _export_plans(db: AsyncSession) -> list[dict[str, Any]]:
    """Every plan of the user, archived ones too, with its full revision history."""
    plans = (await db.scalars(select(Plan).order_by(Plan.created_at, Plan.id))).all()
    exported = []
    for plan in plans:
        revisions = await db.scalars(
            select(PlanRevision)
            .where(PlanRevision.plan_id == plan.id)
            .order_by(PlanRevision.number)
        )
        exported.append(
            {
                "id": plan.id,
                "is_active": plan.is_active,
                "created_at": plan.created_at,
                "archived_at": plan.archived_at,
                "followed_since": plan.followed_since,
                "is_sample": plan.is_sample,
                "current_revision_id": plan.current_revision_id,
                "revisions": [
                    {
                        "id": r.id,
                        "number": r.number,
                        "created_at": r.created_at,
                        "actor_kind": r.actor_kind,
                        "actor_label": r.actor_label,
                        "reason": r.reason,
                        "ops": r.ops,
                        "inverse_ops": r.inverse_ops,
                        "touched_ids": r.touched_ids,
                        "snapshot": r.snapshot,
                        "undoes_revision_id": r.undoes_revision_id,
                        "summary": r.summary,
                        "seen_at": r.seen_at,
                    }
                    for r in revisions
                ],
            }
        )
    return exported


register_exporter("plans", _export_plans)
