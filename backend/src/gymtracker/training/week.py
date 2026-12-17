"""Which workout of the week Today offers.

A pure function, no database. For a plan whose workouts have weekdays it says, for each workout,
whether it is today's, waiting, done, upcoming or open, and which ones Today offers.

The rules (spec: redesign design §3, "A waiting workout"):
- The week is Monday to Sunday and contains `today`. The caller works out `today` in the user's
  time zone and passes only the finished workouts of this week in `done`.
- A workout waits from the day after its weekday until it is done or Sunday ends.
- Today's own workouts come first. Only when none is left, the oldest waiting one is offered.
- A workout done earlier in the week counts as done, so it is not offered again on its day.
- Days before the day the user started following the plan never wait; the start day counts.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

State = Literal["today", "waiting", "done", "upcoming", "open"]  # open: no day, or before following


@dataclass(frozen=True)
class Planned:
    id: str
    weekday: int | None  # 0 = Monday


@dataclass(frozen=True)
class DayState:
    id: str
    state: State
    done_on: date | None


@dataclass(frozen=True)
class Week:
    days: list[DayState]  # in plan order
    offered: list[str]  # today's own first, else the oldest waiting; empty: nothing
    next: tuple[str, date] | None  # the next workout after the offered ones


def week(
    planned: Sequence[Planned],
    done: Mapping[str, date],
    today: date,
    followed_from: date | None,
) -> Week:
    monday = today - timedelta(days=today.weekday())
    start = followed_from or today

    days: list[DayState] = []
    dates: dict[str, date] = {}  # this week's date of each workout that has a weekday
    for p in planned:
        if p.weekday is not None:
            dates[p.id] = monday + timedelta(days=p.weekday)
        days.append(DayState(p.id, _state(p, dates.get(p.id), done, today, start), done.get(p.id)))

    todays = [d.id for d in days if d.state == "today"]
    waiting = [d.id for d in days if d.state == "waiting"]
    if todays:
        offered = todays
    elif waiting:
        # min keeps the first of equal dates, so plan order breaks ties.
        offered = [min(waiting, key=lambda i: dates[i])]
    else:
        offered = []

    upcoming = [d.id for d in days if d.state == "upcoming"]
    if upcoming:
        first = min(upcoming, key=lambda i: dates[i])
        following: tuple[str, date] | None = (first, dates[first])
    else:
        # Next week from Monday, whatever was done this week. min keeps the first of equal days.
        by_day = [(p.weekday, p.id) for p in planned if p.weekday is not None]
        if by_day:
            weekday, first = min(by_day, key=lambda w: w[0])
            following = (first, monday + timedelta(days=7 + weekday))
        else:
            following = None
    return Week(days, offered, following)


def _state(
    p: Planned, on: date | None, done: Mapping[str, date], today: date, start: date
) -> State:
    if p.id in done:
        return "done"
    if on is None or on < start:
        return "open"
    if on == today:
        return "today"
    return "waiting" if on < today else "upcoming"
