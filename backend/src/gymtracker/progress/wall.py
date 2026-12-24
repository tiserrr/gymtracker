"""The wall of every set (spec §6): one stack per workout, one block per set, and what the
period added up to.

A pure function of the training log, a period and a lift: nothing here reads the database or
the clock. Weights are kilograms.
"""

from collections import Counter, defaultdict
from collections.abc import Sequence
from datetime import date
from decimal import Decimal

from pydantic import BaseModel

from gymtracker.progress.facts import Stack, blocks_of, totals_of
from gymtracker.progress.log import Lift, LoggedSession, TrainingLog
from gymtracker.progress.periods import Period, monday
from gymtracker.training.volume import muscle_shares

FRONT = {"quadriceps"}  # main muscles of the front of the legs
BACK = {"hamstrings", "glutes"}  # and of the back


class WallStack(Stack):
    lifts: list[str]  # the slug of each block, beside `blocks`


class WeekTotal(BaseModel):
    week: date  # a Monday
    volume_kg: Decimal


class MuscleSets(BaseModel):
    muscle: str
    sets: Decimal


class Balance(BaseModel):
    """Sets. One that is on both sides of a pair counts in both."""

    push: int
    pull: int
    front: int
    back: int


class WallView(BaseModel):
    sets: int
    volume_kg: Decimal
    stacks: list[WallStack]  # oldest first
    weeks: list[WeekTotal]  # weeks with a set; empty if nothing in the period had weight
    muscles: list[MuscleSets]  # most sets first
    balance: Balance
    lift_sets: int | None  # the chosen lift's sets; None if no lift was chosen


def wall_stack(session: LoggedSession, records: set[str]) -> WallStack:
    blocks = blocks_of(session.sets, records)
    return WallStack(
        session_id=session.id,
        date=session.day,
        workout_name=session.workout_name,
        blocks=[block.record for block in blocks],
        lifts=[block.slug for block in blocks],
    )


def _weeks(sessions: Sequence[LoggedSession]) -> list[WeekTotal]:
    volume: defaultdict[date, Decimal] = defaultdict(Decimal)
    for session in sessions:
        volume[monday(session.day)] += totals_of(session.sets).volume_kg
    if not any(volume.values()):
        return []
    return [WeekTotal(week=week, volume_kg=kg) for week, kg in sorted(volume.items())]


def _muscles(done: Sequence[Lift]) -> list[MuscleSets]:
    """`done` holds the lift of every set."""
    totals: defaultdict[str, float] = defaultdict(float)
    for lift in done:
        for muscle, share in muscle_shares(lift.primary, lift.secondary):
            totals[muscle] += share
    return [
        MuscleSets(muscle=muscle, sets=Decimal(sets))  # exact: only whole and half sets
        for muscle, sets in sorted(totals.items(), key=lambda row: (-row[1], row[0]))
    ]


def _balance(done: Sequence[Lift]) -> Balance:
    return Balance(
        push=sum(lift.pattern == "push" for lift in done),
        pull=sum(lift.pattern == "pull" for lift in done),
        front=sum(not FRONT.isdisjoint(lift.primary) for lift in done),
        back=sum(not BACK.isdisjoint(lift.primary) for lift in done),
    )


def wall(log: TrainingLog, p: Period, slug: str | None) -> WallView:
    """A chosen lift changes `lift_sets` only: the screen keeps every block."""
    sessions = [session for session in log.within(p) if session.sets]
    stacks = [wall_stack(session, log.records) for session in sessions]
    blocks = Counter(lift for stack in stacks for lift in stack.lifts)
    done = [log.lifts[lift] for lift in blocks.elements()]
    totals = totals_of([logged for session in sessions for logged in session.sets])
    return WallView(
        sets=totals.sets,
        volume_kg=totals.volume_kg,
        stacks=stacks,
        weeks=_weeks(sessions),
        muscles=_muscles(done),
        balance=_balance(done),
        lift_sets=None if slug is None else blocks[slug],
    )
