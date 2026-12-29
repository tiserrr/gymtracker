"""The one place that reads working sets for plates, blocks and totals (ADR 0005, spec §5).

`load_facts` reads the caller's logged working sets in ONE query; everything else here works on
that list in memory: a lift's sets for the rules in `bests.py`, the totals, and the stacks of
blocks. Nothing is stored, so a corrected, removed or late-synced set changes every figure.

Only working sets that were not removed, of finished sessions, are read (warm-ups never count).
A set done on both sides (same session, item and `set_index`) is one set and one block, and
both halves add to the weight lifted.
"""

from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import date
from decimal import Decimal
from itertools import groupby
from typing import Literal, NamedTuple
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.progress.bests import (
    LoggedFact,
    Marks,
    SetFact,
    best_after_sessions,
    marks,
    personal_bests,
)
from gymtracker.training.e1rm import epley
from gymtracker.workouts.models import PerformedSet, WorkoutSession


class MarksOut(BaseModel):
    """A lift's marks as the phone gets them (`Marks` in `bests.py`; weights as kg decimals)."""

    start_kg: Decimal | None
    left_kg: Decimal | None
    right_kg: Decimal | None
    reps: int | None
    seconds: int | None
    meters: int | None
    sessions: int

    @classmethod
    def of(cls, found: Marks) -> "MarksOut":
        return cls.model_validate(found, from_attributes=True)


class Stack(BaseModel):
    """One finished workout as a stack of blocks, one block per set."""

    session_id: UUID
    date: date  # in the user's time zone
    workout_name: str
    blocks: list[bool]  # in the order done; True: a personal best


class Totals(BaseModel):
    workouts: int
    sets: int
    volume_kg: Decimal  # weight x reps as typed, over every weighted set


class SetFigures(BaseModel):
    kg: Decimal | None
    reps: int | None
    seconds: int | None
    meters: int | None


class LastSetOut(BaseModel):
    """One set of a lift's session as shown for "last time"."""

    set_index: int  # position in the item; both halves of a one-sided set share it
    kg: Decimal | None
    reps: int | None
    side: str | None
    duration_s: int | None
    distance_m: int | None
    pain: int | None


# --- Reading ------------------------------------------------------------------------------


def _side(stored: str | None) -> Literal["left", "right"] | None:
    return "left" if stored == "left" else "right" if stored == "right" else None


async def load_facts(
    db: AsyncSession,
    zone: ZoneInfo,
    slugs: Collection[str] | None = None,
    *,
    through: WorkoutSession | None = None,
    with_pain: bool = True,
) -> list[LoggedFact]:
    """The caller's logged working sets, oldest session first, then in the order done.

    `slugs` limits the lifts. `through` ends the history at that session (itself included, if it
    is finished), which is how an old session is seen with its own past only. Each fact's
    `session` numbers the finished sessions of its own lift, from 0. Without `with_pain` the facts
    are those of someone who never logged any, so nothing worked out from them can tell.
    """
    # Columns, not ORM rows: Progress reads the whole history at once.
    query = (
        select(
            PerformedSet.id,
            PerformedSet.session_id,
            PerformedSet.exercise_slug,
            PerformedSet.side,
            PerformedSet.weight_kg,
            PerformedSet.reps,
            PerformedSet.duration_s,
            PerformedSet.distance_m,
            PerformedSet.item_id,
            PerformedSet.set_index,
            PerformedSet.completed_at,
            PerformedSet.section_id,
            PerformedSet.started_at,
            PerformedSet.pain,
            WorkoutSession.started_at.label("session_started_at"),
        )
        .join(WorkoutSession, WorkoutSession.id == PerformedSet.session_id)
        .where(
            WorkoutSession.status == "finished",
            PerformedSet.kind == "working",
            PerformedSet.deleted.is_(False),
        )
        .order_by(
            WorkoutSession.started_at,
            WorkoutSession.id,
            PerformedSet.started_at,
            PerformedSet.set_index,
            PerformedSet.id,
        )
    )
    if slugs is not None:
        query = query.where(PerformedSet.exercise_slug.in_(set(slugs)))
    if through is not None:
        query = query.where(
            tuple_(WorkoutSession.started_at, WorkoutSession.id)
            <= tuple_(through.started_at, through.id)
        )
    last_session: dict[str, UUID] = {}  # per lift: the session of its latest fact
    number: dict[str, int] = {}  # per lift: how many sessions so far
    facts = []
    for row in await db.execute(query):
        slug = row.exercise_slug
        if last_session.get(slug) != row.session_id:
            last_session[slug] = row.session_id
            number[slug] = number.get(slug, -1) + 1
        fact = SetFact(
            id=str(row.id),
            session=number[slug],
            slug=slug,
            side=_side(row.side),
            kg=row.weight_kg,
            reps=row.reps,
            seconds=row.duration_s,
            meters=row.distance_m,
        )
        facts.append(
            LoggedFact(
                fact=fact,
                session_id=row.session_id,
                day=row.session_started_at.astimezone(zone).date(),
                item_id=row.item_id,
                set_index=row.set_index,
                completed_at=row.completed_at,
                section_id=row.section_id,
                started_at=row.started_at,
                pain=row.pain if with_pain else None,
            )
        )
    return facts


def logged_by_lift(facts: Iterable[LoggedFact]) -> dict[str, list[LoggedFact]]:
    """The facts of each lift (what was done, so a swapped set counts for the lift done)."""
    found: dict[str, list[LoggedFact]] = {}
    for logged in facts:
        found.setdefault(logged.fact.slug, []).append(logged)
    return found


def by_lift(facts: Sequence[LoggedFact]) -> dict[str, list[SetFact]]:
    return {slug: [x.fact for x in sets] for slug, sets in logged_by_lift(facts).items()}


def sessions_of(lift: Sequence[LoggedFact]) -> list[list[LoggedFact]]:
    """One lift's facts split into its sessions, oldest first."""
    return [list(group) for _, group in groupby(lift, key=lambda logged: logged.session_id)]


def records_of(facts: Sequence[LoggedFact]) -> set[str]:
    """Ids of the personal-best sets of every lift (`personal_bests` in `bests.py`)."""
    records: set[str] = set()
    for sets in by_lift(facts).values():
        records |= personal_bests(sets)
    return records


# --- Totals and stacks --------------------------------------------------------------------


def _set_key(logged: LoggedFact) -> tuple[UUID, str, int]:
    """Both halves of a one-sided set share this key: they are one set."""
    return logged.session_id, logged.item_id, logged.set_index


def totals_of(facts: Sequence[LoggedFact]) -> Totals:
    volume = Decimal(0)
    for logged in facts:
        fact = logged.fact
        if fact.kg is not None and fact.kg > 0 and fact.reps is not None and fact.reps >= 1:
            volume += fact.kg * fact.reps
    return Totals(
        workouts=len({logged.session_id for logged in facts}),
        sets=len({_set_key(logged) for logged in facts}),
        volume_kg=volume,
    )


class Block(NamedTuple):
    """One set as a block of a stack."""

    slug: str
    record: bool  # a personal best


def blocks_of(facts: Iterable[LoggedFact], records: set[str]) -> list[Block]:
    """The blocks of one workout's facts, in the order done: one per set, a personal best if
    either half is."""
    blocks: dict[tuple[UUID, str, int], Block] = {}
    for logged in facts:
        key = _set_key(logged)
        record = logged.fact.id in records or (key in blocks and blocks[key].record)
        blocks[key] = Block(logged.fact.slug, record)
    return list(blocks.values())


def stacks_of(
    facts: Sequence[LoggedFact], names: Mapping[UUID, str], limit: int, records: set[str]
) -> list[Stack]:
    """The newest `limit` workouts as stacks, oldest first. `names` must hold their names."""
    sessions: dict[UUID, list[LoggedFact]] = {}
    for logged in facts:
        sessions.setdefault(logged.session_id, []).append(logged)
    return [
        Stack(
            session_id=session_id,
            date=sessions[session_id][0].day,
            workout_name=names[session_id],
            blocks=[block.record for block in blocks_of(sessions[session_id], records)],
        )
        for session_id in newest_sessions(facts, limit)
    ]


def newest_sessions(facts: Sequence[LoggedFact], limit: int) -> list[UUID]:
    """The ids of the newest `limit` sessions in `facts`, oldest first."""
    return list(dict.fromkeys(logged.session_id for logged in facts))[-limit:]


async def recent_stacks(
    db: AsyncSession,
    zone: ZoneInfo,
    limit: int,
    facts: Sequence[LoggedFact] | None = None,
) -> list[Stack]:
    """The newest `limit` finished workouts as stacks, oldest first.

    Pass `facts` already loaded (all lifts) to avoid reading them again.
    """
    facts = await load_facts(db, zone) if facts is None else facts
    wanted = newest_sessions(facts, limit)
    rows = await db.execute(
        select(WorkoutSession.id, WorkoutSession.workout_name).where(WorkoutSession.id.in_(wanted))
    )
    return stacks_of(
        facts, {session_id: name for session_id, name in rows}, limit, records_of(facts)
    )


# --- Best set -----------------------------------------------------------------------------


def figures_of(fact: SetFact) -> SetFigures:
    return SetFigures(kg=fact.kg, reps=fact.reps, seconds=fact.seconds, meters=fact.meters)


def best_key(figures: SetFigures) -> tuple[int, Decimal, int, int, int]:
    """The order of sets (spec §5.5): weighted ones by estimated max, above all others, which
    go by reps, then time, then distance."""
    if figures.kg is not None and figures.reps is not None:
        estimate = epley(figures.kg, figures.reps)
        if estimate is not None:
            return 1, estimate, 0, 0, 0
    return 0, Decimal(0), figures.reps or 0, figures.seconds or 0, figures.meters or 0


def best_figures(sets: Iterable[SetFigures]) -> SetFigures | None:
    """The best set; the first one wins a tie."""
    return max(sets, key=best_key, default=None)


def best_set(sets: Sequence[SetFact]) -> SetFact | None:
    """The best set (spec §5.5); the first one wins a tie."""
    return max(sets, key=lambda fact: best_key(figures_of(fact)), default=None)


def estimate_of(fact: SetFact) -> Decimal | None:
    if fact.kg is None or fact.reps is None:
        return None
    return epley(fact.kg, fact.reps)


def lower_side(sets: Sequence[SetFact]) -> tuple[Decimal, SetFact] | None:
    """A session's estimated max and the set that gave it, on the weaker side. None unless both
    sides have one; a set without a side counts for both. A tiny weight can round to an
    estimate of 0, which is no value: a change is divided by it."""
    weighted = [fact for fact in sets if estimate_of(fact)]
    left = best_set([fact for fact in weighted if fact.side != "right"])
    right = best_set([fact for fact in weighted if fact.side != "left"])
    if left is None or right is None:
        return None
    weaker = min(left, right, key=lambda fact: best_key(figures_of(fact)))
    estimate = estimate_of(weaker)
    assert estimate is not None
    return estimate, weaker


class SessionFigures(NamedTuple):
    """What measures a lift in one session: both weights are the weaker side's (`lower_side`,
    `Marks.best_kg`), None where one side is missing or nothing had weight and reps."""

    e1rm_kg: Decimal | None
    heaviest_kg: Decimal | None
    best: bool  # a personal best was set, and `heaviest_kg` is the lift's best after the session


def session_figures(lift: Sequence[LoggedFact], records: set[str]) -> dict[UUID, SessionFigures]:
    """The figures of each session of one lift. `lift` is its whole history: the best a session
    is compared with may lie before the period shown."""
    bests = best_after_sessions([logged.fact for logged in lift])
    found = {}
    for session, best in zip(sessions_of(lift), bests, strict=True):
        facts = [logged.fact for logged in session]
        estimate = lower_side(facts)
        kg = marks(facts).best_kg
        # A one-sided record can come from one side while the weaker side is lower: that weight
        # is not the best and is not marked.
        record = any(fact.id in records for fact in facts)
        found[session[0].session_id] = SessionFigures(
            estimate[0] if estimate else None, kg, record and kg is not None and kg == best
        )
    return found


def last_sets_of(lift: Sequence[LoggedFact]) -> list[LoggedFact]:
    """The sets of the lift's latest session, by position and then in the order done."""
    sessions = sessions_of(lift)
    if not sessions:
        return []
    return sorted(sessions[-1], key=lambda logged: (logged.set_index, logged.started_at))


def highest_pain(pains: Iterable[int | None]) -> int | None:
    """The worst pain reported; None if none was."""
    return max((pain for pain in pains if pain is not None), default=None)


def last_set_out(logged: LoggedFact) -> LastSetOut:
    fact = logged.fact
    return LastSetOut(
        set_index=logged.set_index,
        kg=fact.kg,
        reps=fact.reps,
        side=fact.side,
        duration_s=fact.seconds,
        distance_m=fact.meters,
        pain=logged.pain,
    )
