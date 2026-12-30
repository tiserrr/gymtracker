"""Workout routes: prepare, sync, today, and the session history.

Every route runs in the caller's row-level-security transaction, so a session id of another
user is 404, never 403.
"""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep
from gymtracker.db.engine import user_db
from gymtracker.errors import ApiError, log_refusal
from gymtracker.users.consent import on_health_consent_withdrawn
from gymtracker.users.export import register_exporter
from gymtracker.workouts import today as today_module
from gymtracker.workouts.exercise_list import ExerciseList, exercise_list
from gymtracker.workouts.finish import SessionSummary, summarize
from gymtracker.workouts.models import PerformedSet, WorkoutSession
from gymtracker.workouts.prepare import PreparedWorkout, PrepareIn, prepare_session, prepare_workout
from gymtracker.workouts.sync import MAX_SETS, SyncIn, SyncResult, sync

router = APIRouter(tags=["workouts"])

# Sync answers 200 and refuses item by item, so these are logged here, once per code. Not
# `health_consent_required`: that set is stored, without its pain score.
NOT_THE_CALLERS = frozenset({"id_conflict", "unknown_session", "unknown_plan"})


class SessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    plan_id: UUID | None
    plan_revision_id: UUID | None
    workout_id: str
    workout_name: str
    status: str
    started_at: datetime
    ended_at: datetime | None
    predicted_s: int | None
    client_updated_at: datetime
    server_updated_at: datetime
    logged_by: str | None  # the agent it was told to; None: logged in the app
    times_known: bool  # False: only the day is real, not the times of its sets


class SetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    session_id: UUID
    item_id: str
    section_id: str | None
    exercise_slug: str
    set_index: int
    kind: str
    side: str | None
    weight_kg: Decimal | None
    reps: int | None
    duration_s: int | None
    distance_m: int | None
    pain: int | None
    note: str | None
    rest_taken_s: int | None
    started_at: datetime
    completed_at: datetime
    deleted: bool
    client_updated_at: datetime


class SessionDetail(SessionOut):
    snapshot: dict[str, Any]
    sets: list[SetOut]


@router.post("/workouts/prepare")
async def prepare(body: PrepareIn, db: DbDep, at: NowDep) -> PreparedWorkout:
    return await prepare_workout(db, body.plan_id, body.workout_id, at)


@router.get("/workouts/exercises")
async def list_for_the_phone(db: DbDep, at: NowDep) -> ExerciseList:
    """Every exercise in short form, with what the caller did of it, to swap without signal."""
    return await exercise_list(db, at)


@router.post("/sync")
async def sync_from_device(
    body: SyncIn, request: Request, current: CurrentUserDep, at: NowDep
) -> SyncResult:
    """Store sessions and sets made on the phone, possibly offline and possibly twice.

    Answers which ids are safely stored (`accepted_ids`, the phone marks them synced) and which
    were refused, with a code:

    - `id_conflict`: the id belongs to someone else. Nothing was stored; the phone gives the
      item a new id and sends it again.
    - `unknown_session`: a set for a session the caller does not have.
    - `unknown_plan`: a session that names a plan or revision the caller does not have.
    - `health_consent_required`: the set was stored, but without its pain score, because the
      user has not consented to health data. Its id is *also* in `accepted_ids`; the phone
      drops the pain score locally.

    `sessions` says the status each of these workouts has now. A finished one stays finished
    unless the request says a person `reopens` it, so the status may differ from the one sent.

    More than 500 sets in one request is 422 `too_many_sets`: send them in batches.
    """
    if len(body.sets) > MAX_SETS:
        raise ApiError("too_many_sets", 422, {"max": MAX_SETS})
    # An explicit transaction, so everything is committed before the phone hears "accepted".
    async with user_db(current.id) as db:
        result = await sync(db, current.id, body, at)
    for code in sorted({item.code for item in result.rejected} & NOT_THE_CALLERS):
        log_refusal(request, code)
    return result


@router.get("/today")
async def get_today(db: DbDep, at: NowDep) -> today_module.Today:
    return await today_module.today(db, at)


@router.get("/sessions")
async def list_sessions(
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    before: datetime | None = None,
    before_id: UUID | None = None,
) -> list[SessionOut]:
    """Newest first. For the next page, pass the last session's `started_at` as `before` and
    its `id` as `before_id`: sessions are ordered by both, so two that started at the same
    moment are never skipped."""
    query = select(WorkoutSession).order_by(
        WorkoutSession.started_at.desc(), WorkoutSession.id.desc()
    )
    if before is not None and before_id is not None:
        query = query.where(
            tuple_(WorkoutSession.started_at, WorkoutSession.id) < tuple_(before, before_id)
        )
    elif before is not None:
        query = query.where(WorkoutSession.started_at < before)
    rows = await db.scalars(query.limit(limit))
    return [SessionOut.model_validate(row) for row in rows]


async def _session(db: AsyncSession, session_id: UUID) -> WorkoutSession:
    session = await db.get(WorkoutSession, session_id)
    if session is None:
        raise ApiError("session_not_found", 404)
    return session


async def _detail(
    db: AsyncSession, session: WorkoutSession, *, with_deleted: bool
) -> SessionDetail:
    query = select(PerformedSet).where(PerformedSet.session_id == session.id)
    if not with_deleted:
        query = query.where(PerformedSet.deleted.is_(False))
    sets = await db.scalars(query.order_by(PerformedSet.started_at, PerformedSet.set_index))
    return SessionDetail(
        **SessionOut.model_validate(session).model_dump(),
        snapshot=session.snapshot,
        sets=[SetOut.model_validate(s) for s in sets],
    )


@router.get("/sessions/{session_id}")
async def get_session(session_id: UUID, db: DbDep) -> SessionDetail:
    """The session with its sets as done (deleted sets left out)."""
    return await _detail(db, await _session(db, session_id), with_deleted=False)


@router.get("/sessions/{session_id}/prepared")
async def prepare_again(session_id: UUID, db: DbDep) -> PreparedWorkout:
    """What another device needs to go on with this workout: as `POST /workouts/prepare`, but
    from the plan as it was when the workout was started."""
    return await prepare_session(db, await _session(db, session_id))


@router.get("/sessions/{session_id}/summary")
async def get_summary(session_id: UUID, db: DbDep) -> SessionSummary:
    return await summarize(db, session_id)


@router.delete("/sessions/{session_id}", status_code=204, response_class=Response)
async def delete_session(session_id: UUID, db: DbDep) -> Response:
    """Delete a session and its sets for good."""
    # Its sets go with it: their foreign key cascades.
    await db.delete(await _session(db, session_id))
    return Response(status_code=204)


async def _clear_pain(db: AsyncSession) -> None:
    """Withdrawn health consent: forget every pain score (row-level security: the user's)."""
    await db.execute(update(PerformedSet).where(PerformedSet.pain.is_not(None)).values(pain=None))


async def _export_sessions(db: AsyncSession) -> list[dict[str, Any]]:
    """Every session of the user with all its sets, deleted ones included (it is their data)."""
    sessions = await db.scalars(
        select(WorkoutSession).order_by(WorkoutSession.started_at, WorkoutSession.id)
    )
    return [
        (await _detail(db, session, with_deleted=True)).model_dump() for session in sessions.all()
    ]


on_health_consent_withdrawn.append(_clear_pain)
register_exporter("sessions", _export_sessions)
