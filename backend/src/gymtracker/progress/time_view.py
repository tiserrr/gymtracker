"""Time (spec §6): how long workouts, the gaps between sets and the sections take.

Pure functions of the training log and the section times (`log.py`). A workout counts if it has a
working set and a real length; one without is left out of every figure here. So is one that was told
to an agent, also with a length: nobody measured it, and its set times are made up.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from statistics import median
from uuid import UUID

from pydantic import BaseModel

from gymtracker.progress.facts import logged_by_lift, totals_of
from gymtracker.progress.log import LoggedSection, LoggedSession, TrainingLog
from gymtracker.progress.periods import Period

WITHIN_S = 5 * 60  # this close to the prediction is as planned
# A workout longer than both was left open: a night of it would bend the usual length.
OPEN_AFTER_S = 4 * 3600
OPEN_TIMES = 3  # times the prediction
LONGEST_GAP_S = 20 * 60  # longer is a break, not the gap between two sets
GAPS_NEEDED = 5  # fewer say nothing about a lift
GAP_LIFTS = 6


class TimedWorkout(BaseModel):
    session_id: UUID
    day: date
    workout_name: str
    actual_s: int
    predicted_s: int | None


class UsualLength(BaseModel):
    workout_name: str
    session_id: UUID  # the newest done under the name: how the screen asks for only these
    predicted_s: int | None
    actual_s: int
    count: int


class SetGap(BaseModel):
    slug: str
    name: str | None  # None when the library row is gone
    seconds: int


class SectionTime(BaseModel):
    name: str | None
    seconds: int


class TimeView(BaseModel):
    workouts: list[TimedWorkout]  # oldest first
    within: int  # at most five minutes from the prediction
    predicted: int  # how many have a prediction
    usual: list[UsualLength]
    gaps: list[SetGap]
    sections: list[SectionTime]
    total: int  # timed workouts of the whole history


def _length(session: LoggedSession) -> int | None:
    """Seconds the workout took; None if it does not count."""
    took, predicted = session.duration_s, session.predicted_s
    if not session.times_known or not session.sets or took is None or took <= 0:
        return None
    if took > OPEN_AFTER_S and (predicted is None or took > OPEN_TIMES * predicted):
        return None
    return took


def _timed(sessions: Sequence[LoggedSession]) -> list[tuple[LoggedSession, TimedWorkout]]:
    return [
        (
            session,
            TimedWorkout(
                session_id=session.id,
                day=session.day,
                workout_name=session.workout_name,
                actual_s=took,
                predicted_s=session.predicted_s,
            ),
        )
        for session in sessions
        if (took := _length(session)) is not None
    ]


def _usual(workouts: Sequence[TimedWorkout]) -> list[UsualLength]:
    """Per workout name, the most done first. `workouts` is oldest first."""
    by_name: dict[str, list[TimedWorkout]] = {}
    for timed in workouts:
        by_name.setdefault(timed.workout_name, []).append(timed)
    rows = [
        UsualLength(
            workout_name=name,
            session_id=done[-1].session_id,
            predicted_s=next(
                (w.predicted_s for w in reversed(done) if w.predicted_s is not None), None
            ),
            actual_s=round(median(w.actual_s for w in done)),
            count=len(done),
        )
        for name, done in by_name.items()
    ]
    return sorted(rows, key=lambda row: (-row.count, row.workout_name))


def _gaps_of(session: LoggedSession) -> list[tuple[str, float]]:
    """(slug, seconds) from each set of an item to its next one. The two halves of a one-sided
    set are one set, done when the later half is."""
    ends: dict[tuple[str, str, int], datetime] = {}
    for logged in session.sets:
        key = logged.item_id, logged.fact.slug, logged.set_index
        ends[key] = max(logged.completed_at, ends.get(key, logged.completed_at))
    found = []
    for (item, slug, index), end in ends.items():
        if after := ends.get((item, slug, index + 1)):
            seconds = (after - end).total_seconds()
            # 0 or less: a set removed and logged again.
            if 0 < seconds <= LONGEST_GAP_S:
                found.append((slug, seconds))
    return found


def _gaps(log: TrainingLog, sessions: Sequence[LoggedSession]) -> list[SetGap]:
    """The median gap of the lifts with the most sets, of those with enough gaps."""
    gaps: dict[str, list[float]] = {}
    for session in sessions:
        for slug, seconds in _gaps_of(session):
            gaps.setdefault(slug, []).append(seconds)
    lifts = logged_by_lift(logged for session in sessions for logged in session.sets)
    enough = sorted(
        (slug for slug, found in gaps.items() if len(found) >= GAPS_NEEDED),
        key=lambda slug: (-totals_of(lifts[slug]).sets, slug),
    )
    return [
        SetGap(slug=slug, name=log.lifts[slug].name, seconds=round(median(gaps[slug])))
        for slug in enough[:GAP_LIFTS]
    ]


def _sections(
    sections: Mapping[UUID, Sequence[LoggedSection]], sessions: Sequence[LoggedSession]
) -> list[SectionTime]:
    """The median time of each section name over the workouts that have it, the longest first."""
    by_name: dict[str | None, list[float]] = {}
    for session in sessions:
        here: dict[str | None, float] = {}  # sections of one name are one here
        for section in sections.get(session.id, []):
            here[section.name] = here.get(section.name, 0) + section.seconds
        for name, seconds in here.items():
            by_name.setdefault(name, []).append(seconds)
    rows = [SectionTime(name=name, seconds=round(median(t))) for name, t in by_name.items()]
    return sorted(
        (row for row in rows if row.seconds > 0), key=lambda row: (-row.seconds, row.name or "")
    )


def time_view(
    log: TrainingLog,
    sections: Mapping[UUID, Sequence[LoggedSection]],
    p: Period,
    like: UUID | None,
) -> TimeView:
    """`like`, a workout of the log, narrows everything to the workouts of its name, but not
    `usual`, which offers the names, or `total`, which is of the whole history. An id and not the
    name, as an address is logged and a name is free text. It may be outside the period; one that
    is not in the log leaves nothing."""
    in_period = _timed(log.within(p))
    name = next((s.workout_name for s in log.sessions if s.id == like), None)
    chosen = [(s, timed) for s, timed in in_period if like is None or timed.workout_name == name]
    workouts = [timed for _, timed in chosen]
    sessions = [session for session, _ in chosen]
    off = [w.actual_s - w.predicted_s for w in workouts if w.predicted_s is not None]
    return TimeView(
        workouts=workouts,
        within=sum(abs(seconds) <= WITHIN_S for seconds in off),
        predicted=len(off),
        usual=_usual([timed for _, timed in in_period]),
        gaps=_gaps(log, sessions),
        sections=_sections(sections, sessions),
        total=len(_timed(log.sessions)),
    )
