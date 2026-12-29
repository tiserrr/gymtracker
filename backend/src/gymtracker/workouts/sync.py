"""Offline sync: the phone sends the sessions and sets it has not synced yet (spec §9.3).

The same request may arrive twice (a retry after a lost response), edits may arrive out of
order, and a hostile client may send ids it does not own. So every item is upserted by its
client-made id with last-write-wins on `client_updated_at`:

* a new id is inserted;
* a known id of the caller's is updated only if this edit is newer than the stored one, and
  otherwise left alone (an older or repeated edit is still *accepted*: the phone can forget it,
  the server already has something at least as new);
* an id that belongs to another user is refused with `id_conflict`, and that row is never
  touched or described.

One thing is not last write wins: a finished session stays finished until a person reopens it
(ADR 0007). Two devices can have one workout open, and a change on the one that has not heard of
the finish says "active" without meaning it. So its status and `ended_at` go by `_status_rule`:
"active" leaves a finished session finished unless it says `reopens`, and "finished" finishes an
active one also when that was changed later. Every other field is last write wins. The answer says
the status each session has now, so the phone need not guess it.

How `id_conflict` is detected when row-level security hides the other user's row
---------------------------------------------------------------------------------
The statement is `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE stored.client_updated_at <
new.client_updated_at RETURNING id` (for a session also where this finishes it), run as the
caller under row-level security. The primary key is checked against *every* row, hidden or not,
so a foreign id always takes the conflict path. Then one of two things happens:

1. PostgreSQL checks the existing row against the policy's USING clause and, since it is not
   the caller's, raises "new row violates row-level security policy" (SQLSTATE 42501). That
   error is caught inside a savepoint, so the rest of the batch carries on. On PostgreSQL 17
   (what we run) this is what happens, whether the foreign row is older or newer: the tests
   send both.
2. Or nothing is written and no row comes back (the WHERE clause was false). The item is then
   looked up by id as the caller: if row-level security shows it, it is the caller's own row
   holding a newer or equal edit (accepted); if it does not, the id is someone else's
   (`id_conflict`). This also covers a PostgreSQL that evaluated the WHERE clause before the
   policy, so correctness does not rest on that order.

Either way the other user's row is not changed, and the answer is the same code whatever that
row holds.

Who logged a workout (`logged_by`) and whether its times are real (`times_known`) are not in what
the phone sends. They are written once, when an agent logs a workout (`dictated_to`), and no later
edit changes them.

A set may only join a session the caller can see. Foreign-key checks ignore row-level
security, so this is checked here (`unknown_session`) and enforced again by the database with a
foreign key on (session_id, user_id).
"""

from datetime import datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import ColumnElement, and_, case, literal, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.plans.document import Id, Kilograms, Workout
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.users.models import User
from gymtracker.workouts.finish import finish_session
from gymtracker.workouts.models import PerformedSet, WorkoutSession

MAX_SETS = 500
MAX_SESSIONS = 100
RLS_REFUSED = "42501"  # SQLSTATE insufficient_privilege: a row-level security policy said no

RejectCode = Literal["id_conflict", "unknown_session", "unknown_plan", "health_consent_required"]
Outcome = Literal["written", "unchanged", "id_conflict"]


# The limits of a set, which are also those of one told to an agent.
SLUG_LENGTH = 120
Reps = Annotated[int, Field(ge=0, le=1000)]
Seconds = Annotated[int, Field(ge=0, le=36_000)]
Meters = Annotated[int, Field(ge=0, le=1_000_000)]
Pain = Annotated[int, Field(ge=0, le=10)]
Note = Annotated[str, Field(max_length=500)]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SessionUpsert(_In):
    id: UUID
    plan_id: UUID | None = None
    plan_revision_id: UUID | None = None
    workout_id: Id
    workout_name: Annotated[str, Field(min_length=1, max_length=80)]
    snapshot: Workout  # the workout as prepared, then as performed (swaps, added sets)
    status: Literal["active", "finished", "abandoned"]
    started_at: AwareDatetime
    ended_at: AwareDatetime | None = None
    predicted_s: Annotated[int, Field(ge=0, le=86_400)] | None = None
    client_updated_at: AwareDatetime
    # Only for `active`: a person reopened the finished workout. None: an app version from
    # before this field, which cannot say.
    reopens: bool | None = None


class SetUpsert(_In):
    id: UUID
    session_id: UUID
    item_id: Id
    section_id: Id | None = None
    exercise_slug: Annotated[str, Field(min_length=1, max_length=SLUG_LENGTH)]
    set_index: Annotated[int, Field(ge=0, le=200)]
    kind: Literal["warmup", "working"]
    side: Literal["left", "right"] | None = None
    weight_kg: Kilograms | None = None
    reps: Reps | None = None
    duration_s: Seconds | None = None
    distance_m: Meters | None = None
    pain: Pain | None = None
    note: Note | None = None
    rest_taken_s: Annotated[int, Field(ge=0, le=7200)] | None = None
    started_at: AwareDatetime
    completed_at: AwareDatetime
    deleted: bool = False
    client_updated_at: AwareDatetime

    @model_validator(mode="after")
    def _ends_after_start(self) -> Self:
        if self.completed_at < self.started_at:
            raise ValueError("completed_at must not be before started_at")
        return self


class SyncIn(_In):
    sessions: Annotated[list[SessionUpsert], Field(max_length=MAX_SESSIONS)] = []
    # The 500-set limit is checked by the route, so it answers with its own error code.
    sets: list[SetUpsert] = []


class Rejected(BaseModel):
    id: UUID
    code: RejectCode


class SessionStatus(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    status: Literal["active", "finished", "abandoned"]
    ended_at: datetime | None


class SyncResult(BaseModel):
    accepted_ids: list[UUID]
    rejected: list[Rejected]
    # What the server has now, for each session accepted and each that an accepted set is in.
    sessions: list[SessionStatus]


def _sqlstate(error: DBAPIError) -> str | None:
    """The SQLSTATE behind a driver error (asyncpg keeps it on the original exception)."""
    for candidate in (error.orig, getattr(error.orig, "__cause__", None)):
        code = getattr(candidate, "sqlstate", None)
        if isinstance(code, str):
            return code
    return None


type Columns = dict[str, ColumnElement[Any]]
# What an update of a row that is there leaves alone, whoever sends it.
_NEVER_CHANGE = frozenset({"id", "user_id", "logged_by", "times_known"})


def _status_rule(
    sent: Columns, newer: ColumnElement[bool], reopens: bool | None
) -> tuple[Columns, ColumnElement[bool]]:
    """What an update of a session writes, and when: a finished one stays finished (see above).

    PostgreSQL locks the stored row and then works this out from what it holds, so it is also
    right when two devices send at the same moment.
    """
    stored = WorkoutSession
    finishes = and_(stored.status == "active", sent["status"] == "finished")
    # Not when unknown (None): an older app version, whose reopening must not be lost.
    says_no = literal(reopens is False)
    stays = and_(stored.status == "finished", sent["status"] == "active", says_no)
    changes: Columns = {
        name: case((newer, value), else_=getattr(stored, name)) for name, value in sent.items()
    }
    for name in ("status", "ended_at"):
        changes[name] = case((stays, getattr(stored, name)), else_=sent[name])
    changes["server_updated_at"] = sent["server_updated_at"]
    return changes, or_(newer, finishes)


async def _upsert(
    db: AsyncSession,
    model: type[WorkoutSession] | type[PerformedSet],
    values: dict[str, Any],
    *,
    reopens: bool | None = None,
) -> Outcome:
    """Insert or, if newer, update one row by id. See the module docstring for the cases."""
    new_row = insert(model).values(**values)
    changes: Columns = {
        name: new_row.excluded[name] for name in values if name not in _NEVER_CHANGE
    }
    where = model.client_updated_at < new_row.excluded.client_updated_at
    if model is WorkoutSession:
        changes, where = _status_rule(changes, where, reopens)
    statement = new_row.on_conflict_do_update(
        index_elements=[model.id], set_=changes, where=where
    ).returning(model.id)
    try:
        # A savepoint per item: one refused row must not abort the whole batch.
        async with db.begin_nested():
            written = (await db.execute(statement)).scalar_one_or_none()
    except DBAPIError as error:
        if _sqlstate(error) == RLS_REFUSED:
            return "id_conflict"
        raise
    if written is not None:
        return "written"
    is_mine = await db.scalar(select(model.id).where(model.id == values["id"]))
    return "unchanged" if is_mine is not None else "id_conflict"


async def _own_plan(db: AsyncSession, item: SessionUpsert) -> tuple[bool, UUID | None]:
    """Check the session's plan and revision are the caller's; returns (ok, plan id).

    Either may be sent alone. A revision names its plan, so a revision alone fills in the plan
    id; sent together they must match. Row-level security hides other users' plans.
    """
    plan_id = item.plan_id
    if item.plan_revision_id is not None:
        revision = await db.get(PlanRevision, item.plan_revision_id)
        if revision is None or (plan_id is not None and revision.plan_id != plan_id):
            return False, None
        plan_id = revision.plan_id
    if plan_id is not None and await db.get(Plan, plan_id) is None:
        return False, None
    return True, plan_id


async def sync(
    db: AsyncSession,
    user_id: UUID,
    body: SyncIn,
    now: datetime,
    *,
    dictated_to: str | None = None,
) -> SyncResult:
    """Store what the phone sent; see the module docstring. Sessions go first, so a new session
    and its sets can come in the same request, and finished sessions are finished last, once
    their sets are in (`finish_session` learns from each session only once).

    `dictated_to`: the name of the agent that logs this instead of the phone. The times of the sets
    are then made up."""
    source = {} if dictated_to is None else {"logged_by": dictated_to, "times_known": False}
    accepted: list[UUID] = []
    rejected: list[Rejected] = []
    to_finish: list[UUID] = []

    for session in body.sessions:
        plan_ok, plan_id = await _own_plan(db, session)
        if not plan_ok:
            rejected.append(Rejected(id=session.id, code="unknown_plan"))
            continue
        outcome = await _upsert(
            db,
            WorkoutSession,
            {
                **session.model_dump(exclude={"snapshot", "reopens"}),
                "plan_id": plan_id,
                "snapshot": session.snapshot.model_dump(mode="json"),
                "user_id": user_id,
                "server_updated_at": now,
                **source,
            },
            reopens=session.reopens,
        )
        if outcome == "id_conflict":
            rejected.append(Rejected(id=session.id, code="id_conflict"))
            continue
        accepted.append(session.id)
        if outcome == "written" and session.status == "finished" and session.id not in to_finish:
            to_finish.append(session.id)

    # FOR SHARE: a consent withdrawal running at the same time waits for this transaction (or
    # this one for it), so a pain score can never slip in after the withdrawal cleared them.
    consent_at = await db.scalar(
        select(User.health_consent_at).where(User.id == user_id).with_for_update(read=True)
    )
    has_consent = consent_at is not None
    wanted = {s.session_id for s in body.sets}
    known = set(await db.scalars(select(WorkoutSession.id).where(WorkoutSession.id.in_(wanted))))
    told = known.union(accepted)  # only sessions so far, and only the caller's own
    for performed in body.sets:
        if performed.session_id not in known:
            rejected.append(Rejected(id=performed.id, code="unknown_session"))
            continue
        values = {**performed.model_dump(), "user_id": user_id}
        pain_dropped = performed.pain is not None and not has_consent
        if pain_dropped:
            values["pain"] = None  # stored without it; the phone is told to drop it too
        outcome = await _upsert(db, PerformedSet, values)
        if outcome == "id_conflict":
            rejected.append(Rejected(id=performed.id, code="id_conflict"))
            continue
        accepted.append(performed.id)
        if pain_dropped:
            rejected.append(Rejected(id=performed.id, code="health_consent_required"))

    for session_id in to_finish:
        await finish_session(db, user_id, session_id)
    has_now = await db.execute(
        select(WorkoutSession.id, WorkoutSession.status, WorkoutSession.ended_at)
        .where(WorkoutSession.id.in_(told))
        .order_by(WorkoutSession.id)
    )
    return SyncResult(
        accepted_ids=accepted,
        rejected=rejected,
        sessions=[SessionStatus.model_validate(row) for row in has_now],
    )
