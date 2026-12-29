"""A change to a plan as the app shows it: which workouts, what was done, with which exercises.

The Agents page shows it for each line of what agents did, and the plan for the changes of agents
the person has not looked at yet. Neither reads a whole document: a page of them would be
megabytes.
"""

from collections.abc import Collection
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import cast, func, select
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise
from gymtracker.plans.describe import ChangeLine
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.progress.queries import exercise_names

MOST_UNSEEN = 50  # listed at once


class ChangedWorkout(BaseModel):
    name: str
    weekday: int | None  # 0 is Monday; None in a rotation


class ShownExercise(BaseModel):
    slug: str
    name: str
    images: list[str]
    is_custom: bool  # the person's own, with the name as they wrote it


class Change(BaseModel):
    revision_id: UUID
    plan_id: UUID | None  # None: the person deleted the plan since
    kind: Literal["changed", "made", "undone"]  # "made": a new plan
    # The workouts it was in, as they are after the change.
    workouts: list[ChangedWorkout]
    whole_plan: bool  # not, or not only, in workouts that can be named
    lines: list[ChangeLine]
    exercises: list[ShownExercise]  # those the lines name and the library still has
    unseen: bool  # an agent made it, and the person has not looked at it


class AgentChange(Change):
    """A change to look at: the line on Today, and the review it opens."""

    at: datetime
    agent: str  # what it calls itself
    reason: str | None


def _changed_workouts(
    lines: list[ChangeLine], names: list[str], weekdays: list[int | None]
) -> tuple[list[ChangedWorkout], bool]:
    """The workouts the lines name, and whether that leaves something out: the plan itself, a
    workout that was taken away, or one of two with the same name."""
    found: list[ChangedWorkout] = []
    for name in dict.fromkeys(line.workout for line in lines):
        if name is None or names.count(name) != 1:
            return [], True
        found.append(ChangedWorkout(name=name, weekday=weekdays[names.index(name)]))
    return found, not found


async def changes_of(db: AsyncSession, revision_ids: Collection[UUID]) -> dict[UUID, AgentChange]:
    """By revision, in two queries for the exercises and one for the rest, however many."""
    r = PlanRevision

    def of_each_workout(field: str) -> Any:
        """Not the whole document: a page of them would be megabytes."""
        path = cast(f"$.workouts[*].{field}", JSONPATH)
        return func.jsonb_path_query_array(r.snapshot, path).label(field)

    query = (
        select(r.id, r.number, r.undoes_revision_id, r.summary, r.plan_id, Plan.archived_at)
        .add_columns(r.created_at, r.actor_kind, r.actor_label, r.reason, r.seen_at)
        .add_columns(of_each_workout("name"), of_each_workout("weekday"))
        .join(Plan, Plan.id == r.plan_id)
        .where(r.id.in_(revision_ids))
    )
    rows = (await db.execute(query)).all()
    lines = {row.id: [ChangeLine.model_validate(x) for x in row.summary or []] for row in rows}
    exercises = await _exercises(
        db, {slug for of_one in lines.values() for line in of_one for slug in line.exercises}
    )
    found = {}
    for row in rows:
        slugs = dict.fromkeys(slug for line in lines[row.id] for slug in line.exercises)
        workouts, whole_plan = _changed_workouts(lines[row.id], row.name, row.weekday)
        found[row.id] = AgentChange(
            revision_id=row.id,
            plan_id=row.plan_id if row.archived_at is None else None,
            kind="undone" if row.undoes_revision_id else "made" if row.number == 1 else "changed",
            workouts=workouts,
            whole_plan=whole_plan,
            lines=lines[row.id],
            exercises=[exercises[slug] for slug in slugs if slug in exercises],
            unseen=row.actor_kind == "agent" and row.seen_at is None,
            at=row.created_at,
            agent=row.actor_label,
            reason=row.reason,
        )
    return found


async def _exercises(db: AsyncSession, slugs: Collection[str]) -> dict[str, ShownExercise]:
    rows = (
        await db.execute(
            select(Exercise.id, Exercise.slug, Exercise.images, Exercise.user_id).where(
                Exercise.slug.in_(slugs)
            )
        )
    ).all()
    names = await exercise_names(db, [row.id for row in rows])
    return {
        row.slug: ShownExercise(
            slug=row.slug,
            name=names[row.id],
            images=row.images,
            is_custom=row.user_id is not None,
        )
        for row in rows
    }


async def unseen_ids(db: AsyncSession, plan_ids: Collection[UUID]) -> dict[UUID, list[UUID]]:
    """What agents changed in each plan and the person has not looked at yet, the newest first.
    One query for all plans. Of a plan that was deleted there is nothing to look at."""
    r = PlanRevision
    newest = func.row_number().over(partition_by=r.plan_id, order_by=r.number.desc())
    ranked = (
        select(r.id, r.plan_id, newest.label("place"))
        .join(Plan, Plan.id == r.plan_id)
        .where(r.plan_id.in_(plan_ids), Plan.archived_at.is_(None))
        .where(r.actor_kind == "agent", r.seen_at.is_(None))
        .subquery()
    )
    rows = await db.execute(
        select(ranked.c.id, ranked.c.plan_id)
        .where(ranked.c.place <= MOST_UNSEEN)
        .order_by(ranked.c.place)
    )
    found: dict[UUID, list[UUID]] = {}
    for id_, plan_id in rows:
        found.setdefault(plan_id, []).append(id_)
    return found


async def unseen_changes(db: AsyncSession, plan_id: UUID) -> list[AgentChange]:
    """The same, with all there is to show of each."""
    ids = (await unseen_ids(db, [plan_id])).get(plan_id, [])
    if not ids:
        return []
    changes = await changes_of(db, ids)
    return [changes[id_] for id_ in ids]
