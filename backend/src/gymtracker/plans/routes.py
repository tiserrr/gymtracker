"""Plan routes: create, read, edit with ops, history, undo, activate and archive.

Every route goes through `service.py` inside the caller's row-level-security transaction, so a
plan or revision id of another user is 404, never 403.
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep
from gymtracker.exercises.models import Exercise
from gymtracker.plans import service
from gymtracker.plans.document import ExerciseItem, PlanDocument
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.plans.ops import Op
from gymtracker.plans.service import YOU, RevisionSummary, UndoMode
from gymtracker.training.prediction import WorkoutPrediction, predict_workout
from gymtracker.training.volume import ExerciseInfo, weekly_sets_by_muscle
from gymtracker.users.export import register_exporter
from gymtracker.users.models import UserSettings
from gymtracker.workouts.finish import load_corrections, prediction_settings

router = APIRouter(prefix="/plans", tags=["plans"])


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PlanIn(_In):
    document: PlanDocument


class PlanChange(_In):
    base_revision_id: UUID
    ops: Annotated[list[Op], Field(min_length=1, max_length=500)]
    reason: Annotated[str | None, Field(max_length=500)] = None


class UndoIn(_In):
    mode: UndoMode


class PlanPrediction(BaseModel):
    workouts: dict[str, WorkoutPrediction]  # workout id -> predicted time
    week_total_s: int  # every workout of the plan added up
    sets_by_muscle: dict[str, float]


class PlanOut(BaseModel):
    id: UUID
    is_active: bool
    revision_id: UUID
    document: PlanDocument
    prediction: PlanPrediction


def _slugs_in(doc: PlanDocument) -> set[str]:
    slugs: set[str] = set()
    for workout in doc.workouts:
        for section in workout.sections:
            for item in section.items:
                if isinstance(item, ExerciseItem):
                    slugs.add(item.exercise)
                else:
                    slugs.update(member.exercise for member in item.members)
    return slugs


async def predict_plan(db: AsyncSession, doc: PlanDocument) -> PlanPrediction:
    """Time and weekly volume for a plan, from the user's settings, their learned pace and the
    exercise library.

    Plan-level warm-up counts are the configured steps (preparing a workout knows the real
    ones). Learned corrections apply per exercise once it has 3 sessions (spec §9.6).
    """
    settings = prediction_settings(await db.scalar(select(UserSettings)))
    corrections = await load_corrections(db)
    # One query for every exercise in the plan (row-level security hides other users' custom ones).
    rows = await db.execute(
        select(Exercise.slug, Exercise.primary_muscles, Exercise.secondary_muscles).where(
            Exercise.slug.in_(_slugs_in(doc))
        )
    )
    exercises = {slug: ExerciseInfo(primary, secondary) for slug, primary, secondary in rows}

    workouts = {}
    for workout in doc.workouts:
        warmup_counts = {
            item.id: len(item.warmup.sets) if item.warmup.enabled else 0
            for section in workout.sections
            for item in section.items
            if isinstance(item, ExerciseItem)
        }
        workouts[workout.id] = predict_workout(
            workout, settings=settings, warmup_counts=warmup_counts, corrections=corrections
        )
    return PlanPrediction(
        workouts=workouts,
        week_total_s=sum(p.total_s for p in workouts.values()),
        sets_by_muscle=weekly_sets_by_muscle(doc, exercises),
    )


async def _out(db: AsyncSession, plan: Plan) -> PlanOut:
    revision = await service.current_revision(db, plan)
    doc = service.document_of(revision)
    return PlanOut(
        id=plan.id,
        is_active=plan.is_active,
        revision_id=revision.id,
        document=doc,
        prediction=await predict_plan(db, doc),
    )


@router.get("")
async def list_plans(db: DbDep) -> list[PlanOut]:
    plans = await db.scalars(
        select(Plan).where(Plan.archived_at.is_(None)).order_by(Plan.created_at, Plan.id)
    )
    return [await _out(db, plan) for plan in plans]


@router.post("", status_code=201)
async def create_plan(body: PlanIn, db: DbDep, current: CurrentUserDep) -> PlanOut:
    plan = await service.create_plan(db, current.id, body.document, actor=YOU)
    return await _out(db, plan)


@router.post("/import", status_code=201)
async def import_plan(body: PlanIn, db: DbDep, current: CurrentUserDep) -> PlanOut:
    """Create a plan from a whole document made elsewhere (the reference fixture, or in stage 2
    the owner's private plan). The document is validated exactly like an editor's."""
    plan = await service.create_plan(db, current.id, body.document, actor=YOU)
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
    )
    return await _out(db, await service.get_plan(db, plan_id))


@router.post("/{plan_id}/activate")
async def activate_plan(plan_id: UUID, db: DbDep) -> PlanOut:
    return await _out(db, await service.activate(db, plan_id))


@router.delete("/{plan_id}", status_code=204, response_class=Response)
async def archive_plan(plan_id: UUID, db: DbDep, at: NowDep) -> Response:
    await service.archive(db, plan_id, at)
    return Response(status_code=204)


@router.get("/{plan_id}/revisions")
async def list_revisions(plan_id: UUID, db: DbDep) -> list[RevisionSummary]:
    await service.get_plan(db, plan_id)  # 404 for a plan that is not the caller's
    return await service.list_revisions(db, plan_id)


@router.get("/{plan_id}/revisions/{revision_id}/conflicts")
async def revision_conflicts(plan_id: UUID, revision_id: UUID, db: DbDep) -> list[str]:
    await service.get_plan(db, plan_id)
    return await service.conflicts(db, plan_id, revision_id)


@router.post("/{plan_id}/revisions/{revision_id}/undo")
async def undo_revision(
    plan_id: UUID, revision_id: UUID, body: UndoIn, db: DbDep, current: CurrentUserDep
) -> PlanOut:
    await service.undo_revision(db, current.id, plan_id, revision_id, body.mode, actor=YOU)
    return await _out(db, await service.get_plan(db, plan_id))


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
                    }
                    for r in revisions
                ],
            }
        )
    return exported


register_exporter("plans", _export_plans)
