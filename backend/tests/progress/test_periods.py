"""The periods of Progress: they start on a Monday and include this week."""

from datetime import date

import pytest

from gymtracker.progress.periods import Period, PeriodKey, monday, period

WEDNESDAY = date(2026, 12, 16)


@pytest.mark.parametrize(
    ("key", "first"),
    [
        ("4w", date(2026, 11, 23)),
        ("12w", date(2026, 9, 28)),
        ("1y", date(2025, 12, 22)),
        ("all", None),
    ],
)
def test_period_starts_on_a_monday(key: PeriodKey, first: date | None) -> None:
    assert period(key, WEDNESDAY) == Period(first=first, last=WEDNESDAY)


@pytest.mark.parametrize("today", [date(2026, 12, 14), date(2026, 12, 20)])  # Monday, Sunday
def test_the_week_counts_the_same_from_monday_to_sunday(today: date) -> None:
    assert period("4w", today) == Period(first=date(2026, 11, 23), last=today)


def test_monday() -> None:
    assert monday(date(2026, 12, 14)) == date(2026, 12, 14)
    assert monday(date(2026, 12, 20)) == date(2026, 12, 14)
    assert monday(date(2027, 1, 1)) == date(2026, 12, 28)  # across the year
