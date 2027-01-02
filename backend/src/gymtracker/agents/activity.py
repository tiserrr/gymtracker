"""What the agents did, as lines a person can read.

There is a row for each call, and one question to an agent can make thirty of them. So calls that
say the same are one line: looking things up, and the same thing done or refused again. A change
and a logged workout always have a line of their own. PostgreSQL puts the rows together, and only
the lines of one page are filled in, with a number of queries that does not depend on how many
there are.
"""

import base64
import binascii
from collections.abc import Collection, Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import DateTime, Row, case, cast, func, literal, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.mcp_server.activity import AgentActivity
from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.plans.changes import Change, changes_of
from gymtracker.progress.facts import blocks_of, load_facts, records_of
from gymtracker.users.models import UserSettings
from gymtracker.workouts.models import WorkoutSession

# The tools that only look something up. A test holds them against the list of tools.
READING = frozenset(
    {
        "get_profile",
        "get_coaching_guide",
        "search_exercises",
        "get_exercise",
        "get_plan",
        "get_workout_history",
        "get_exercise_progress",
        "list_plan_changes",
    }
)
NOT_ALLOWED = "missing_permission"
A_PAUSE = timedelta(hours=1)  # after it, the same thing is a new line


class LoggedWorkout(BaseModel):
    id: UUID
    date: date  # in the person's time zone
    name: str
    blocks: list[bool]  # a set each, in the order done; True: a personal best


class ActivityLine(BaseModel):
    """One call that made something, or several calls that say the same."""

    id: UUID  # of the newest call in it
    at: datetime  # of the newest call
    connection_id: UUID
    agent: str | None  # what it calls itself
    tools: list[str]
    calls: int
    error_code: str | None  # None: it worked, or some of it did
    made_something: bool  # and if `change` and `workout` are null, that is gone now
    change: Change | None = None
    workout: LoggedWorkout | None = None


class ActivityPage(BaseModel):
    lines: list[ActivityLine]  # the newest first
    more: str | None  # `before` for the next page; None at the end


# --- Where a page begins --------------------------------------------------------------------


def encode_place(at: datetime, id_: UUID) -> str:
    return base64.urlsafe_b64encode(f"{at.isoformat()} {id_}".encode()).decode()


def decode_place(place: str) -> tuple[datetime, UUID]:
    """ValueError for anything `encode_place` did not make."""
    try:
        at, id_ = base64.urlsafe_b64decode(place.encode()).decode().split(" ")
        moment = datetime.fromisoformat(at)
        if moment.tzinfo is None:
            raise ValueError("not a place in the list")
        return moment.astimezone(UTC), UUID(id_)
    except (binascii.Error, UnicodeError, OverflowError) as error:
        raise ValueError("not a place in the list") from error


# --- Putting calls together -----------------------------------------------------------------


async def _midnights(db: AsyncSession, zone: ZoneInfo) -> list[datetime]:
    """Where the person's days begin, from the first day with a call to the last.

    Worked out here because PostgreSQL does not know every name of a time zone that Python does,
    `Europe/Kiev` for one, and browsers still send such names.
    """
    calls = select(func.min(AgentActivity.at), func.max(AgentActivity.at))
    first, last = (await db.execute(calls)).one()
    if first is None:
        return []
    day, end = (at.astimezone(zone).date() for at in (first, last))
    days = [day + timedelta(days=n) for n in range((end - day).days + 1)]
    return [datetime.combine(day, time.min, zone).astimezone(UTC) for day in days]


async def _lines(
    db: AsyncSession,
    zone: ZoneInfo,
    connection_id: UUID | None,
    before: tuple[datetime, UUID] | None,
    limit: int,
) -> Sequence[Row[Any]]:
    """The newest lines, and one more if there are others.

    All rows of the person are read each time (at most 20,000), so a line is the same whichever
    page it is on.
    """
    a = AgentActivity
    made = a.plan_revision_id.is_not(None) | a.session_id.is_not(None)
    says = case(
        (made, func.concat("made ", a.id)),
        (a.error_code == NOT_ALLOWED, func.concat("not allowed ", a.tool)),
        # Agents try things: a slug that does not exist, say. No line of its own for that.
        (a.tool.in_(READING), "reading"),
        else_=func.concat(a.ok, " ", a.tool),
    )
    in_order: dict[str, Any] = {"partition_by": a.connection_id, "order_by": (a.at, a.id)}
    midnights = cast(await _midnights(db, zone), ARRAY(DateTime(timezone=True)))
    day = func.width_bucket(a.at, midnights)  # which of them came last before it
    rows = select(
        a.id, a.at, a.connection_id, a.tool, a.ok, a.error_code, a.plan_revision_id, a.session_id,
        case(
            (
                says.is_distinct_from(func.lag(says).over(**in_order))
                | (a.at - func.lag(a.at).over(**in_order) > A_PAUSE)
                | (day != func.lag(day).over(**in_order)),
                1,
            ),
            else_=0,
        ).label("begins"),
    )  # fmt: skip
    if connection_id is not None:
        rows = rows.where(a.connection_id == connection_id)
    r = rows.subquery()
    numbered = select(
        r,
        func.sum(r.c.begins)
        .over(partition_by=r.c.connection_id, order_by=(r.c.at, r.c.id))
        .label("line"),
    ).subquery()
    n = numbered.c

    def newest(column: Any) -> Any:
        return func.array_agg(aggregate_order_by(column, n.at.desc(), n.id.desc()))[1]

    grouped = (
        select(
            newest(n.id).label("id"),
            func.max(n.at).label("at"),
            n.connection_id,
            func.array_agg(n.tool.distinct()).label("tools"),
            func.array_agg(n.tool.distinct()).filter(n.ok).label("tools_ok"),
            func.count().label("calls"),
            func.bool_or(n.ok).label("ok"),
            newest(n.error_code).label("error_code"),
            newest(n.plan_revision_id).label("plan_revision_id"),
            newest(n.session_id).label("session_id"),
        )
        .group_by(n.connection_id, n.line)
        .subquery()
    )
    query = select(grouped).order_by(grouped.c.at.desc(), grouped.c.id.desc()).limit(limit + 1)
    if before is not None:
        at, id_ = before
        query = query.where(tuple_(grouped.c.at, grouped.c.id) < tuple_(literal(at), literal(id_)))
    return (await db.execute(query)).all()


# --- What they made -------------------------------------------------------------------------


async def _workouts(
    db: AsyncSession, zone: ZoneInfo, session_ids: Collection[UUID]
) -> dict[UUID, LoggedWorkout]:
    s = WorkoutSession
    rows = (
        await db.execute(
            select(s.id, s.started_at, s.workout_name).where(
                s.id.in_(session_ids), s.status == "finished"
            )
        )
    ).all()
    # Which sets are personal bests can only be told from all of them.
    facts = await load_facts(db, zone)
    records = records_of(facts)
    return {
        row.id: LoggedWorkout(
            id=row.id,
            date=row.started_at.astimezone(zone).date(),
            name=row.workout_name,
            blocks=[
                block.record
                for block in blocks_of((f for f in facts if f.session_id == row.id), records)
            ],
        )
        for row in rows
    }


async def _agents(db: AsyncSession, user_id: UUID, ids: Collection[UUID]) -> dict[UUID, str | None]:
    rows = await db.execute(
        select(AgentConnection.id, OAuthClient.name)
        .join(OAuthClient, OAuthClient.id == AgentConnection.oauth_client_id)
        .where(AgentConnection.user_id == user_id, AgentConnection.id.in_(ids))
    )
    return {row.id: row.name for row in rows}


async def activity_page(
    db: AsyncSession,
    user_id: UUID,
    connection_id: UUID | None,
    before: tuple[datetime, UUID] | None,
    limit: int,
) -> ActivityPage:
    zone = ZoneInfo((await db.scalars(select(UserSettings.timezone))).one())
    rows = await _lines(db, zone, connection_id, before, limit)
    shown = rows[:limit]
    revisions = {row.plan_revision_id for row in shown if row.plan_revision_id}
    sessions = {row.session_id for row in shown if row.session_id}
    agents = await _agents(db, user_id, {row.connection_id for row in shown}) if shown else {}
    changes = await changes_of(db, revisions) if revisions else {}
    workouts = await _workouts(db, zone, sessions) if sessions else {}
    return ActivityPage(
        lines=[
            ActivityLine(
                id=row.id,
                at=row.at,
                connection_id=row.connection_id,
                agent=agents[row.connection_id],
                tools=row.tools_ok or row.tools,
                calls=row.calls,
                error_code=None if row.ok else row.error_code,
                made_something=bool(row.plan_revision_id or row.session_id),
                change=changes.get(row.plan_revision_id),
                workout=workouts.get(row.session_id),
            )
            for row in shown
        ],
        more=encode_place(shown[-1].at, shown[-1].id) if len(rows) > limit else None,
    )
