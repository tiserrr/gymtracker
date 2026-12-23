"""A lift's marks and personal bests, worked out from its logged sets (ADR 0005, spec §5.4).

Pure functions of a list of sets: nothing here reads the database or the clock. The sets are
those of ONE lift, working sets that were not removed, of finished sessions, oldest session first.
`facts.py` builds them from the database; the phone has the same rules in `lib/plates.ts`, and
both run `fixtures/plate-cases.json`.

A set counts for the weight when it has a weight above 0 and at least 1 rep. A set done on one
side counts for that side; a set without a side counts for both.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime
from decimal import Decimal
from itertools import accumulate, groupby
from typing import Literal
from uuid import UUID


@dataclass(frozen=True)
class SetFact:
    """One set as the rules see it. `session` numbers the lift's finished sessions, oldest first."""

    id: str
    session: int
    slug: str
    side: Literal["left", "right"] | None
    kg: Decimal | None
    reps: int | None
    seconds: int | None
    meters: int | None


@dataclass(frozen=True)
class LoggedFact:
    """A `SetFact` and where it came from. `facts.py` reads these; Progress uses the rest."""

    fact: SetFact
    session_id: UUID
    day: date
    item_id: str
    set_index: int
    completed_at: datetime
    section_id: str | None
    started_at: datetime
    pain: int | None


@dataclass(frozen=True)
class Marks:
    """One lift after its finished sessions: the heaviest of each side, and the other bests."""

    start_kg: Decimal | None  # the best after the first session in which the lift has one
    left_kg: Decimal | None
    right_kg: Decimal | None
    reps: int | None  # most reps in a set, longest time, longest distance
    seconds: int | None
    meters: int | None
    sessions: int

    @property
    def best_kg(self) -> Decimal | None:
        """The lower side; None unless both sides have a weight."""
        if self.left_kg is None or self.right_kg is None:
            return None
        return min(self.left_kg, self.right_kg)


def _counts_for_weight(fact: SetFact) -> bool:
    return fact.kg is not None and fact.kg > 0 and fact.reps is not None and fact.reps >= 1


def _positive(value: int | None) -> int | None:
    return value if value is not None and value >= 1 else None


def _higher[T: (Decimal, int)](current: T | None, new: T) -> T:
    return new if current is None or new > current else current


def _by_session(sets: Sequence[SetFact]) -> list[list[SetFact]]:
    return [list(group) for _, group in groupby(sets, key=lambda fact: fact.session)]


@dataclass(frozen=True)
class _Sides:
    """The heaviest weight of each side so far."""

    left: Decimal | None = None
    right: Decimal | None = None

    def add(self, fact: SetFact) -> "_Sides":
        if not _counts_for_weight(fact):
            return self
        assert fact.kg is not None
        left, right = self.left, self.right
        if fact.side != "right":
            left = _higher(left, fact.kg)
        if fact.side != "left":
            right = _higher(right, fact.kg)
        return replace(self, left=left, right=right)

    @property
    def best(self) -> Decimal | None:
        if self.left is None or self.right is None:
            return None
        return min(self.left, self.right)


def marks(sets: Sequence[SetFact]) -> Marks:
    """The marks of one lift; `sets` are in order, oldest session first."""
    sessions = _by_session(sets)
    sides = _Sides()
    start: Decimal | None = None
    reps = seconds = meters = None
    for session in sessions:
        for fact in session:
            sides = sides.add(fact)
            if (n := _positive(fact.reps)) is not None:
                reps = _higher(reps, n)
            if (n := _positive(fact.seconds)) is not None:
                seconds = _higher(seconds, n)
            if (n := _positive(fact.meters)) is not None:
                meters = _higher(meters, n)
        if start is None:
            start = sides.best
    return Marks(start, sides.left, sides.right, reps, seconds, meters, len(sessions))


def best_after_sessions(sets: Sequence[SetFact]) -> list[Decimal | None]:
    """The lift's best weight (`Marks.best_kg`) as it stood after each of its sessions."""
    sides = _Sides()
    bests = []
    for session in _by_session(sets):
        for fact in session:
            sides = sides.add(fact)
        bests.append(sides.best)
    return bests


def _weight_record(session: Sequence[SetFact], before: _Sides) -> str | None:
    """The first set of the session that reached the session's best, if that beats `before`."""
    running = list(accumulate(session, _Sides.add, initial=before))[1:]  # the state after each set
    final = running[-1].best
    if before.best is None or final is None or final <= before.best:
        return None
    return next(
        fact.id for fact, state in zip(session, running, strict=True) if state.best == final
    )


def _count_record(values: Sequence[tuple[str, int | None]], before: int | None) -> str | None:
    """The first set with the session's highest value, if it beats `before` (None: no best yet)."""
    counted = [(id_, value) for id_, value in values if value is not None]
    if before is None or not counted:
        return None
    top = max(value for _, value in counted)
    if top <= before:
        return None
    return next(id_ for id_, value in counted if value == top)


def personal_bests(sets: Sequence[SetFact]) -> set[str]:
    """Ids of the record sets of one lift: at most one per session, never in the first.

    A record takes the lift to a new heaviest weight (both sides, for a one-sided lift). A lift
    counts as weighted from its first session with weight on: from then on sets without weight
    set no best, and earlier bests stay. Lifts without weight use the most reps, the longest
    time or the longest distance. The first session with weight is no record either.
    """
    records: set[str] = set()
    sides = _Sides()
    weighted = False
    reps = seconds = meters = None  # bests before the session, only while the lift is unweighted
    for session in _by_session(sets):
        weighted = weighted or any(_counts_for_weight(fact) for fact in session)
        if weighted:
            record = _weight_record(session, sides)
            for fact in session:
                sides = sides.add(fact)
        else:
            record = (
                _count_record([(f.id, _positive(f.reps)) for f in session], reps)
                or _count_record([(f.id, _positive(f.seconds)) for f in session], seconds)
                or _count_record([(f.id, _positive(f.meters)) for f in session], meters)
            )
            for fact in session:
                reps = _higher(reps, n) if (n := _positive(fact.reps)) else reps
                seconds = _higher(seconds, n) if (n := _positive(fact.seconds)) else seconds
                meters = _higher(meters, n) if (n := _positive(fact.meters)) else meters
        if record is not None:
            records.add(record)
    return records
