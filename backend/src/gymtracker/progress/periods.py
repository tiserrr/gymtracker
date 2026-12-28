"""The stretch of time a Progress view covers: whole weeks, from a Monday, this week included."""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

PeriodKey = Literal["4w", "12w", "1y", "all"]
_WEEKS: dict[PeriodKey, int] = {"4w": 4, "12w": 12, "1y": 52}


@dataclass(frozen=True)
class Period:
    """Without a first day it is "all": `TrainingLog.within` then does not apply `last` either."""

    first: date | None  # None: from the start
    last: date


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())  # weekday(): 0 is Monday


def last_weeks(weeks: int, today: date) -> Period:
    return Period(first=monday(today) - timedelta(weeks=weeks - 1), last=today)


def period(key: PeriodKey, today: date) -> Period:
    weeks = _WEEKS.get(key)
    return Period(None, today) if weeks is None else last_weeks(weeks, today)
