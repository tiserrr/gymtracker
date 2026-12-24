"""Compare: one stretch of time against the one before it. The rules run on logs made by hand
(see `test_trend.py`); the route tests go through sync. Every name and number is invented.
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

import httpx2
import pytest

from conftest import FakeClock, SignedInClient
from gymtracker.progress.bests import SetFact
from gymtracker.progress.compare import Comparison, Range, Span, compare_view, ranges
from gymtracker.progress.log import TrainingLog
from progress.test_trend import done, figures, log_of, timed
from workouts_support import SQUAT, create_plan, log_session, plan_document

TODAY = date(2026, 12, 16)  # month: 1 to 16 December against 1 to 16 November
BEFORE = date(2026, 11, 3)
NOW = date(2026, 12, 2)


def month_log(before: Sequence[SetFact], now: Sequence[SetFact]) -> TrainingLog:
    """One workout in each month."""
    return replace(log_of((BEFORE, before), (NOW, now)), today=TODAY)


def span_of(first: str, last: str) -> Range:
    return Range(first=date.fromisoformat(first), last=date.fromisoformat(last))


# --- Ranges -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("today", "now", "before"),
    [
        ("2026-12-16", ("2026-12-01", "2026-12-16"), ("2026-11-01", "2026-11-16")),
        # February is shorter: to its last day, in a leap year too.
        ("2026-03-31", ("2026-03-01", "2026-03-31"), ("2026-02-01", "2026-02-28")),
        ("2028-03-31", ("2028-03-01", "2028-03-31"), ("2028-02-01", "2028-02-29")),
        ("2028-02-29", ("2028-02-01", "2028-02-29"), ("2028-01-01", "2028-01-29")),
        # January: last month is December of the year before.
        ("2026-01-05", ("2026-01-01", "2026-01-05"), ("2025-12-01", "2025-12-05")),
        ("2026-12-01", ("2026-12-01", "2026-12-01"), ("2026-11-01", "2026-11-01")),
    ],
)
def test_this_month_against_the_same_days_of_last(
    today: str, now: tuple[str, str], before: tuple[str, str]
) -> None:
    assert ranges("month", date.fromisoformat(today)) == (span_of(*now), span_of(*before))


@pytest.mark.parametrize(("span", "weeks"), [("4w", 4), ("12w", 12), ("1y", 52)])
def test_weeks_end_today_and_touch_the_ones_before(span: Span, weeks: int) -> None:
    now, before = ranges(span, TODAY)

    assert now.last == TODAY
    assert before.last == now.first - timedelta(days=1)
    for part in (now, before):
        assert (part.last - part.first).days + 1 == 7 * weeks


# --- Totals -------------------------------------------------------------------------------


def test_the_totals_of_each_range() -> None:
    log = log_of(
        (date(2026, 10, 30), [done(kg="200")]),  # before both
        (date(2026, 11, 2), [done(kg="100", reps=5), done(kg="100", reps=5)]),
        (date(2026, 11, 16), [done(kg="100", reps=5)]),  # the last day counted
        (date(2026, 11, 17), [done(kg="100")]),  # after the same days of November
        (date(2026, 12, 1), []),  # no working set: not a workout
        (date(2026, 12, 2), [done(kg="210", reps=2), done("plank", None, None, seconds=30)]),
        (date(2026, 12, 17), [done(kg="300")]),  # after today
    )

    view = compare_view(replace(log, today=TODAY), "month")

    assert view.totals_before.model_dump() == {
        "workouts": 2,
        "sets": 3,
        "volume_kg": Decimal(1500),
        "personal_bests": 0,
    }
    assert view.totals_now.model_dump() == {
        "workouts": 1,
        "sets": 2,
        "volume_kg": Decimal(420),
        "personal_bests": 1,  # 210 beats the 200 of October
    }
    assert view.since == date(2026, 10, 30)


# --- Lifts --------------------------------------------------------------------------------


def test_a_lift_of_one_range_only_is_left_out() -> None:
    view = compare_view(
        month_log([done("squat"), done("row")], [done("squat"), done("dip")]), "month"
    )

    assert [lift.slug for lift in view.lifts] == ["squat"]
    assert view.lifts[0].name == "Squat"


def test_the_heaviest_set_is_the_figure_and_the_biggest_change_comes_first() -> None:
    before = [done("bench", "50"), done("row", "40"), done("squat", "100"), done("curl", "20")]
    now = [
        done("bench", "45"),  # -10 %
        done("row", "40"),
        done("squat", "110"),  # +10 %
        done("squat", "80", 20),  # a higher estimate, but lighter
        done("curl", "25"),  # +25 %
    ]

    view = compare_view(month_log(before, now), "month")

    assert [(x.slug, x.result) for x in view.lifts] == [
        ("curl", "better"),
        ("squat", "better"),
        ("row", "same"),
        ("bench", "less"),
    ]
    squat = view.lifts[1]
    assert (squat.before, squat.now) == (figures(kg="100"), figures(kg="110"))
    assert view.went_up == 2


@pytest.mark.parametrize(
    ("units", "results", "went_up"),
    [
        ("kg", [("bench", "better"), ("squat", "better"), ("row", "same"), ("curl", "less")], 2),
        # 100 kg and 220.5 lb logged as such (100.017 kg) both show as 220.5 lb.
        ("lb", [("bench", "better"), ("curl", "same"), ("row", "same"), ("squat", "same")], 1),
    ],
)
def test_what_shows_as_the_same_weight_is_the_same(
    units: Literal["kg", "lb"], results: list[tuple[str, str]], went_up: int
) -> None:
    before = [done("squat", "100"), done("curl", "100.017"), done("row", "0.02"), done("bench")]
    now = [done("squat", "100.017"), done("curl", "100"), done("row", "0.02"), done("bench", "120")]

    view = compare_view(replace(month_log(before, now), units=units), "month")

    assert [(x.slug, x.result) for x in view.lifts] == results
    assert view.went_up == went_up


def test_equal_changes_go_by_slug() -> None:
    view = compare_view(
        month_log([done("row", "40"), done("dip", "20")], [done("row", "44"), done("dip", "22")]),
        "month",
    )

    assert [x.slug for x in view.lifts] == ["dip", "row"]


@pytest.mark.parametrize(
    ("before", "now", "shown"),
    [
        (done("x", None, 8), done("x", None, 10), (figures(reps=8), figures(reps=10))),
        (timed("x", 30), timed("x", 45), (figures(seconds=30), figures(seconds=45))),
        (
            done("x", None, None, meters=20),
            done("x", None, None, meters=30),
            (figures(meters=20), figures(meters=30)),
        ),
    ],
)
def test_a_lift_without_weight_has_reps_time_or_distance(
    before: SetFact, now: SetFact, shown: tuple[object, object]
) -> None:
    [lift] = compare_view(month_log([before], [now]), "month").lifts

    assert (lift.before, lift.now, lift.result) == (*shown, "better")


@pytest.mark.parametrize(
    ("before", "now"),
    [
        ([done("x", None, 10)], [done("x", "10", 1)]),  # reps against kilograms
        ([done("x", None, 10)], [timed("x", 10)]),
        ([done("x", None, None)], [done("x", None, None)]),  # nothing to measure
        # A weighted lift with one side only has no figure.
        ([done("x", "10")], [done("x", "12", side="left")]),
    ],
)
def test_figures_that_cannot_be_compared_are_left_out(
    before: list[SetFact], now: list[SetFact]
) -> None:
    view = compare_view(month_log(before, now), "month")

    assert (view.lifts, view.went_up, view.ready) == ([], 0, True)


@pytest.mark.parametrize(("first", "then"), [("right", "right"), ("left", "right")])
def test_a_lift_without_weight_takes_the_best_of_either_side(first: str, then: str) -> None:
    log = month_log([done("x", None, 8, side=first)], [done("x", None, 9, side=then)])

    [lift] = compare_view(log, "month").lifts

    assert (lift.before, lift.now, lift.result) == (figures(reps=8), figures(reps=9), "better")


def test_a_one_sided_lift_takes_the_weaker_side() -> None:
    before = [done("x", "10", side="left"), done("x", "12", side="right")]
    now = [done("x", "14", side="left"), done("x", "11", side="right")]

    [lift] = compare_view(month_log(before, now), "month").lifts

    assert (lift.before, lift.now) == (figures(kg="10"), figures(kg="11"))


# --- Ready --------------------------------------------------------------------------------


def test_not_ready_with_one_month() -> None:
    log = replace(log_of((NOW, [done()])), today=TODAY)

    view = compare_view(log, "month")

    assert (view.ready, view.lifts, view.since) == (False, [], NOW)
    assert (view.totals_now.workouts, view.totals_before.workouts) == (1, 0)


def test_not_ready_after_a_pause_keeps_the_first_day() -> None:
    log = replace(log_of((date(2026, 9, 1), [done()]), (NOW, [done()])), today=TODAY)

    view = compare_view(log, "month")

    assert (view.ready, view.since) == (False, date(2026, 9, 1))


def test_the_first_day_is_that_of_a_workout_with_a_working_set() -> None:
    log = replace(log_of((date(2026, 9, 1), []), (NOW, [done()])), today=TODAY)

    assert compare_view(log, "month").since == NOW


# --- The route ----------------------------------------------------------------------------

URL = "/api/v1/progress/compare"


async def read(http: httpx2.AsyncClient, **params: str) -> Comparison:
    response = await http.get(URL, params=params)
    assert response.status_code == 200, response.text
    return Comparison.model_validate(response.json())


@pytest.mark.usefixtures("seeded_library")
@pytest.mark.parametrize("span", [None, "month", "4w", "12w", "1y"])
async def test_the_route_compares_each_span(
    signed_in_client: SignedInClient, clock: FakeClock, span: Any
) -> None:
    clock.current = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    expected = ranges(span or "month", TODAY)
    for part, kg in zip(expected, ["70", "60"], strict=True):
        started = datetime.combine(part.first, datetime.min.time(), UTC) + timedelta(hours=18)
        await log_session(http, plan, started, [(kg, 5)])

    view = await read(http, **({"span": span} if span else {}))

    assert (view.now, view.before) == expected
    [squat] = view.lifts
    assert (squat.slug, squat.result, view.went_up, view.ready) == (SQUAT, "better", 1, True)
    assert squat.name
    assert (squat.before.kg, squat.now.kg) == (Decimal(60), Decimal(70))


async def test_the_route_refuses_other_spans_and_strangers(
    signed_in_client: SignedInClient, api: httpx2.AsyncClient
) -> None:
    signed_out = await api.get(URL)
    assert (signed_out.status_code, signed_out.json()["error"]["code"]) == (401, "not_signed_in")
    http = await signed_in_client("ada@example.org")

    response = await http.get(URL, params={"span": "all"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_the_route_of_an_empty_account(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("ada@example.org")

    view = await read(http)

    assert (view.lifts, view.went_up, view.ready, view.since) == ([], 0, False, None)
    assert view.totals_now.model_dump() == view.totals_before.model_dump()
    assert view.totals_now.workouts == 0


@pytest.mark.usefixtures("seeded_library")
async def test_the_route_holds_only_the_callers_workouts(
    signed_in_client: SignedInClient,
) -> None:
    owner = await signed_in_client("owner@example.org")
    plan = await create_plan(owner, plan_document())
    await log_session(owner, plan, datetime(2026, 11, 3, 18, 0, tzinfo=UTC), [("60", 5)])
    await log_session(owner, plan, datetime(2026, 12, 7, 18, 0, tzinfo=UTC), [("65", 5)])
    other = await signed_in_client("other@example.org")

    view = await read(other)

    assert (view.lifts, view.since, view.totals_now.sets, view.totals_before.sets) == (
        [],
        None,
        0,
        0,
    )
    assert (await read(owner)).went_up == 1


async def test_today_is_the_users_own_day(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    """30 November, 23:00 UTC, is 1 December in Helsinki."""
    clock.current = datetime(2026, 11, 30, 23, 0, tzinfo=UTC)
    http = await signed_in_client("ada@example.org")
    assert (await read(http)).now == span_of("2026-11-01", "2026-11-30")

    settings = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**settings, "timezone": "Europe/Helsinki"})

    assert (await read(http)).now == span_of("2026-12-01", "2026-12-01")
