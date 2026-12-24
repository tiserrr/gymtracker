"""Records and the month pages: what was won, and every past month.

The rules run on logs made by hand (see `test_trend.py`; their today is 23 December 2026); the
route tests go through sync. Every name and number is invented.
"""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx2
import pytest

from conftest import FakeClock, SignedInClient
from gymtracker.progress.bests import SetFact
from gymtracker.progress.log import TrainingLog
from gymtracker.progress.recap import MonthPage, RecordsView, month_page, records_view
from progress.test_trend import done, figures, log_of, timed
from progress.test_wall import paired
from workouts_support import SQUAT, create_plan, log_session, plan_document

MON = date(2026, 11, 2)  # a Monday
SEP, OCT = date(2026, 9, 7), date(2026, 10, 5)  # Mondays


def day(n: int) -> date:
    return MON + timedelta(days=n)


def records_of_view(log: TrainingLog) -> list[tuple[date, str, object]]:
    return [(row.day, row.slug, row.figures) for row in records_view(log).records]


def page(log: TrainingLog, month: str = "2026-11") -> MonthPage:
    found = month_page(log, month)
    assert found is not None
    return found


# --- Records ------------------------------------------------------------------------------


def test_records_are_newest_first() -> None:
    log = log_of(
        (day(0), [done("squat", "60", 5), done("row", "40", 5)]),
        (day(1), [done("row", "45", 5), done("squat", "70", 5)]),  # both on one day
        (day(1), [done("row", "50", 5)]),  # a second workout that day
        (day(2), [done("squat", "80", 3)]),
    )

    view = records_view(log)

    assert records_of_view(log) == [
        (day(2), "squat", figures(kg="80", reps=3)),
        (day(1), "row", figures(kg="50", reps=5)),
        (day(1), "squat", figures(kg="70", reps=5)),
        (day(1), "row", figures(kg="45", reps=5)),
    ]
    first = view.records[0]
    assert (first.name, first.session_id) == ("Squat", log.sessions[3].id)


def test_an_equal_weight_later_is_no_record() -> None:
    log = log_of(*((day(n), [done("squat", kg, 5)]) for n, kg in enumerate(["60", "70", "70"])))

    assert records_of_view(log) == [(day(1), "squat", figures(kg="70", reps=5))]


def test_a_record_of_a_one_sided_lift_holds_the_weaker_side() -> None:
    """The right arm reaches 25 first; the left set of 30 is not where the lift's best went."""
    log = log_of(
        (day(0), [done("row", "20", 8, side="left"), done("row", "20", 8, side="right")]),
        (day(1), [done("row", "25", 6, side="right"), done("row", "30", 10, side="left")]),
    )
    log = paired(paired(log, 0, 0), 1, 0)

    assert records_of_view(log) == [(day(1), "row", figures(kg="25"))]


def test_a_record_set_of_the_new_best_keeps_its_reps() -> None:
    log = log_of(
        (day(0), [done("row", "20", 8, side="left"), done("row", "20", 8, side="right")]),
        (day(1), [done("row", "30", 10, side="left"), done("row", "25", 6, side="right")]),
    )

    assert records_of_view(log) == [(day(1), "row", figures(kg="25", reps=6))]


def test_a_record_without_weight_holds_only_the_figure_that_set_it() -> None:
    log = log_of(
        (day(0), [done("pushups", None, 8), timed("plank", 30)]),
        (day(1), [done("pushups", "0", 9), timed("plank", 40)]),
    )

    assert records_of_view(log) == [
        (day(1), "plank", figures(seconds=40)),
        (day(1), "pushups", figures(reps=9)),
    ]


def rowed(seconds: int, meters: int, reps: int | None = None) -> SetFact:
    return done("row", None, reps, seconds=seconds, meters=meters)


@pytest.mark.parametrize(
    ("first", "then", "shown"),
    [
        (rowed(72, 250), rowed(76, 250), figures(seconds=76)),
        (rowed(72, 250), rowed(72, 300), figures(meters=300)),
        (rowed(72, 250), rowed(76, 300), figures(seconds=76)),  # time is tried first
        (rowed(72, 250, 10), rowed(76, 300, 12), figures(reps=12)),  # and reps before it
    ],
)
def test_a_record_names_what_was_beaten(first: SetFact, then: SetFact, shown: object) -> None:
    log = log_of((day(0), [first]), (day(1), [then]))

    assert records_of_view(log) == [(day(1), "row", shown)]


def test_each_record_is_measured_against_what_came_before_it() -> None:
    log = log_of(
        (day(0), [rowed(72, 300)]),
        (day(1), [rowed(76, 250)]),  # longer
        (day(2), [rowed(70, 350)]),  # farther only, and farther than ever
    )

    assert records_of_view(log) == [
        (day(2), "row", figures(meters=350)),
        (day(1), "row", figures(seconds=76)),
    ]


# --- Highlights ---------------------------------------------------------------------------


def test_the_heaviest_day_and_the_week_with_most_sets() -> None:
    log = log_of(
        (day(0), [done("squat", "100", 10)]),  # 1000 kg, the first to it
        (day(1), [done("squat", "10", 1), done("squat", "10", 1)]),  # week of 3 sets
        (day(7), [done("squat", "100", 10)]),  # 1000 kg again
        (day(8), [done("squat", "10", 1), done("squat", "10", 1)]),  # 3 sets again
    )

    found = records_view(log).highlights

    assert found.heaviest_day is not None and found.most_sets_week is not None
    assert (found.heaviest_day.session_id, found.heaviest_day.day) == (log.sessions[0].id, day(0))
    assert found.heaviest_day.volume_kg == 1000
    assert (found.most_sets_week.week, found.most_sets_week.sets) == (day(0), 3)


def test_two_halves_are_one_set_of_the_week() -> None:
    log = log_of(
        (day(0), [done("row", "20", side="left"), done("row", "20", side="right")]),
        (day(7), [timed("plank", 30), timed("plank", 30)]),
    )

    found = records_view(paired(log, 0, 0)).highlights.most_sets_week

    assert found is not None and (found.week, found.sets) == (day(7), 2)


def test_without_weight_there_is_no_heaviest_day_and_no_weekday() -> None:
    log = log_of(*((day(7 * n), [timed("plank", 30)]) for n in range(3)))

    found = records_view(log).highlights

    assert (found.heaviest_day, found.strongest_weekday) == (None, None)
    assert found.most_sets_week is not None


def week_days(*volumes: tuple[int, str]) -> TrainingLog:
    """One workout of one single per (day from Monday 5 October, kg), given oldest first."""
    return log_of(*((OCT + timedelta(days=n), [done("squat", kg)]) for n, kg in volumes))


def test_a_weekday_needs_three_workouts() -> None:
    log = week_days((0, "50"), (1, "500"), (7, "50"), (8, "500"), (14, "50"))
    log = replace(
        log,
        sessions=[*log.sessions, replace(log.sessions[1], day=day(1), weekday=1, sets=[])],
    )

    assert records_view(log).highlights.strongest_weekday == 0


def test_the_strongest_weekday_has_the_highest_average_workout() -> None:
    # Mondays lift 400 in all, Thursdays 360, but a Thursday more per workout.
    log = week_days(
        *((7 * n, "100") for n in range(4)),
        *((3 + 7 * n, "120") for n in range(4, 7)),
    )

    assert records_view(log).highlights.strongest_weekday == 3


def test_equal_weekdays_go_to_the_earlier_one() -> None:
    log = week_days((2, "100"), (7, "100"), (9, "100"), (14, "100"), (16, "100"), (21, "100"))

    assert records_view(log).highlights.strongest_weekday == 0


def test_an_empty_log_has_no_records_and_no_highlights() -> None:
    view = records_view(log_of())

    assert (view.records, view.months) == ([], [])
    assert view.highlights.model_dump() == {
        "heaviest_day": None,
        "most_sets_week": None,
        "strongest_weekday": None,
    }


# --- The months ---------------------------------------------------------------------------


def test_only_past_months_with_a_workout_have_a_line_and_a_page() -> None:
    log = log_of(
        (SEP, []),  # warm-ups only
        (OCT, [done("squat", "100", 5)]),
        (date(2026, 11, 30), [done("squat", "50", 2)]),
        (date(2026, 12, 1), [done("squat", "90")]),  # this month
    )

    lines = records_view(log).months

    assert [(x.month, x.workouts, x.volume_kg) for x in lines] == [
        ("2026-11", 1, Decimal(100)),
        ("2026-10", 1, Decimal(500)),
    ]
    for month in ["2026-09", "2026-08", "2026-12", "2027-01"]:
        assert month_page(log, month) is None


def test_months_are_newest_first_across_a_new_year() -> None:
    log = replace(
        log_of(
            (date(2026, 11, 30), [done("squat", "100")]),
            (date(2026, 12, 31), [done("squat", "110")]),
            (date(2027, 1, 4), [done("squat", "120")]),
        ),
        today=date(2027, 2, 1),
    )

    assert [line.month for line in records_view(log).months] == ["2027-01", "2026-12", "2026-11"]
    view = page(log, "2027-01")
    assert (view.month, view.workouts) == ("2027-01", 1)
    [squat] = view.improved
    assert (squat.first, squat.now) == (figures(kg="110", reps=1), figures(kg="120", reps=1))


def november() -> TrainingLog:
    return log_of(
        (SEP, [done("squat", "60", 5)]),  # 70.0, the best before November
        (OCT, [done("squat", "60", 1)]),  # later and lower
        (day(0), [done("squat", "80", 5), done("row", "40", 10), done("squat", "80", 5)]),
        (day(2), [done("squat", "80", 2)]),
        (day(4), [done("squat", "60", 1)]),  # the fifth workout ever
    )


def test_the_page_of_november() -> None:
    log = november()

    view = page(log)

    assert (view.month, view.workouts, view.sets, view.volume_kg) == (
        "2026-11",
        3,
        5,
        Decimal(1420),
    )
    assert [(p.family, p.value, p.slug, p.won_on) for p in view.plates] == [
        ("workouts", Decimal(5), None, day(4)),
        ("weight", Decimal(80), "squat", day(0)),
        ("weight", Decimal(70), "squat", day(0)),
    ]
    assert [(s.date, s.lifts) for s in view.stacks] == [
        (day(0), ["squat", "row", "squat"]),
        (day(2), ["squat"]),
        (day(4), ["squat"]),
    ]
    assert view.stacks[0].blocks == [True, False, False]
    [squat] = view.improved
    assert (squat.slug, squat.name) == ("squat", "Squat")
    assert (squat.first, squat.now) == (figures(kg="60", reps=5), figures(kg="80", reps=5))
    assert squat.percent == pytest.approx((93.3 - 70) / 70 * 100)
    assert view.heaviest is not None
    assert view.heaviest.model_dump() == {
        "session_id": log.sessions[2].id,
        "day": day(0),
        "workout_name": "Day A",
        "volume_kg": Decimal(1200),
        "sets": 3,
    }


def test_a_month_has_only_the_plates_won_in_it() -> None:
    log = november()

    october = page(log, "2026-10")

    assert october.plates == []
    lines = {line.month: line.plates for line in records_view(log).months}
    assert lines == {"2026-11": 3, "2026-10": 0, "2026-09": 1}  # September: the first workout
    assert all(len(page(log, month).plates) == count for month, count in lines.items())


def test_a_month_without_weight_has_no_heaviest_workout() -> None:
    log = log_of((day(0), [timed("plank", 30)]))

    assert page(log).heaviest is None


def test_january_looks_back_to_december() -> None:
    log = replace(
        log_of(
            (date(2026, 11, 30), [done("squat", "100")]),
            (date(2026, 12, 31), [done("squat", "110")]),
            (date(2027, 1, 4), [done("squat", "120")]),
        ),
        today=date(2027, 1, 5),
    )

    assert [line.month for line in records_view(log).months] == ["2026-12", "2026-11"]
    [squat] = page(log, "2026-12").improved
    assert (squat.first, squat.now) == (figures(kg="100", reps=1), figures(kg="110", reps=1))
    assert month_page(log, "2027-01") is None


def test_the_first_month_ever_has_nothing_to_improve_on() -> None:
    log = log_of((day(0), [done("squat", "60")]), (day(7), [done("squat", "90")]))

    assert page(log).improved == []


def then_and_now(before: list[SetFact], now: list[SetFact]) -> TrainingLog:
    return log_of((OCT, before), (MON, now))


def improved(before: list[SetFact], now: list[SetFact]) -> list[tuple[str, object, object]]:
    return [(x.slug, x.first, x.now) for x in page(then_and_now(before, now)).improved]


def test_only_an_increase_improves() -> None:
    before = [done("less", "100"), done("same", "100")]
    now = [done("less", "90"), done("same", "100"), done("new", "50")]

    assert improved(before, now) == []


@pytest.mark.parametrize(
    ("before", "now"),
    [
        (done("x", "10"), done("x", None, 30)),
        (done("x", None, 8), done("x", "20", 30)),
        # Ten reps and forty seconds cannot be compared.
        (done("x", None, 10), timed("x", 40)),
        # Weight on one side only is no estimate, and the lift is not one without weight.
        (done("x", None, 8), done("x", "20", 30, side="left")),
    ],
)
def test_a_lift_measured_differently_is_left_out(before: SetFact, now: SetFact) -> None:
    assert improved([before], [now]) == []


@pytest.mark.parametrize("split", ["before", "now", "both"])
def test_sides_logged_on_different_days_are_no_estimate(split: str) -> None:
    """Each side has a weight, but no session has both: the lift is weighted, so its
    weights are not compared in place of estimates."""

    def month(start: date, kg: str, apart: bool) -> list[tuple[date, list[SetFact]]]:
        left, right = done("row", kg, side="left"), done("row", kg, side="right")
        if apart:
            return [(start, [left]), (start + timedelta(days=1), [right])]
        return [(start, [left, right])]

    log = log_of(
        *month(OCT, "20", split in ("before", "both")),
        *month(MON, "30", split in ("now", "both")),
    )

    assert page(log).improved == []


def test_lifts_without_weight_improve_by_reps_time_or_distance() -> None:
    before = [done("a", None, 8, side="left"), timed("b", 30), done("c", None, None, meters=20)]
    now = [done("a", None, 10, side="right"), timed("b", 36), done("c", None, None, meters=22)]

    assert improved(before, now) == [
        ("a", figures(reps=8), figures(reps=10)),
        ("b", figures(seconds=30), figures(seconds=36)),
        ("c", figures(meters=20), figures(meters=22)),
    ]


def test_a_one_sided_lift_improves_on_the_weaker_side() -> None:
    before = [done("row", "20", side="left"), done("row", "30", side="right")]
    now = [done("row", "22", side="left"), done("row", "21", side="right")]

    assert improved(before, now) == [("row", figures(kg="20", reps=1), figures(kg="21", reps=1))]


def test_at_most_four_the_largest_percent_first() -> None:
    gains = {"e": "101", "d": "120", "c": "110", "b": "110", "a": "105"}
    log = then_and_now(
        [done(slug, "100") for slug in gains], [done(slug, kg) for slug, kg in gains.items()]
    )

    assert [x.slug for x in page(log).improved] == ["d", "b", "c", "a"]


# --- The routes ---------------------------------------------------------------------------

RECORDS = "/api/v1/progress/records"
MONTHS = "/api/v1/progress/months"


async def two_months(http: httpx2.AsyncClient, *kg: str) -> None:
    """A squat workout in October and one in November 2026 (the clock says 10 December)."""
    plan = await create_plan(http, plan_document())
    for month, weight in zip([10, 11], kg, strict=True):
        await log_session(http, plan, datetime(2026, month, 9, 18, 0, tzinfo=UTC), [(weight, 5)])


@pytest.mark.usefixtures("seeded_library")
async def test_the_routes_hold_the_callers_own_months(signed_in_client: SignedInClient) -> None:
    owner = await signed_in_client("owner@example.org")
    await two_months(owner, "60", "70")
    other = await signed_in_client("other@example.org")

    nothing = await other.get(f"{MONTHS}/2026-11")

    assert (nothing.status_code, nothing.json()["error"]["code"]) == (404, "month_not_found")
    empty = RecordsView.model_validate((await other.get(RECORDS)).json())
    assert (empty.records, empty.months, empty.highlights.heaviest_day) == ([], [], None)

    mine = RecordsView.model_validate((await owner.get(RECORDS)).json())
    assert [(row.slug, row.figures.kg) for row in mine.records] == [(SQUAT, Decimal(70))]
    assert mine.records[0].name
    assert [line.month for line in mine.months] == ["2026-11", "2026-10"]
    response = await owner.get(f"{MONTHS}/2026-11")
    assert response.status_code == 200, response.text
    view = MonthPage.model_validate(response.json())
    assert (view.workouts, view.volume_kg, [x.slug for x in view.improved]) == (
        1,
        Decimal(350),
        [SQUAT],
    )

    await two_months(other, "40", "40")
    theirs = MonthPage.model_validate((await other.get(f"{MONTHS}/2026-11")).json())
    assert (theirs.workouts, theirs.volume_kg, theirs.improved) == (1, Decimal(200), [])


@pytest.mark.parametrize("month", ["2026-13", "2026-00", "2026-1", "abc", "2026-11-01"])
async def test_a_month_that_is_none_is_refused(
    signed_in_client: SignedInClient, month: str
) -> None:
    http = await signed_in_client("ada@example.org")

    response = await http.get(f"{MONTHS}/{month}")

    assert (response.status_code, response.json()["error"]["code"]) == (422, "invalid_input")


@pytest.mark.usefixtures("seeded_library")
@pytest.mark.parametrize("month", ["0000-01", "2026-09", "2026-12", "2027-01"])
async def test_a_month_without_a_page_is_not_found(
    signed_in_client: SignedInClient, month: str
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, datetime(2026, 12, 7, 18, 0, tzinfo=UTC), [("60", 5)])

    response = await http.get(f"{MONTHS}/{month}")

    assert (response.status_code, response.json()["error"]["code"]) == (404, "month_not_found")


@pytest.mark.usefixtures("seeded_library")
async def test_the_month_is_over_by_the_users_own_day(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    """30 November, 23:00 UTC, is 1 December in Helsinki."""
    clock.current = datetime(2026, 11, 30, 23, 0, tzinfo=UTC)
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, datetime(2026, 11, 9, 18, 0, tzinfo=UTC), [("60", 5)])
    assert (await http.get(f"{MONTHS}/2026-11")).status_code == 404

    settings = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**settings, "timezone": "Europe/Helsinki"})

    assert (await http.get(f"{MONTHS}/2026-11")).status_code == 200


@pytest.mark.usefixtures("seeded_library")
async def test_workouts_at_a_months_edge_go_by_the_users_own_day(
    signed_in_client: SignedInClient,
) -> None:
    """Helsinki is two hours ahead of UTC then: 23:30 on 31 October and 00:30 on 1 November
    there are both 31 October in UTC."""
    http = await signed_in_client("ada@example.org")
    settings = (await http.get("/api/v1/me/settings")).json()
    await http.put("/api/v1/me/settings", json={**settings, "timezone": "Europe/Helsinki"})
    plan = await create_plan(http, plan_document())
    await log_session(http, plan, datetime(2026, 10, 31, 21, 30, tzinfo=UTC), [("60", 5)])
    await log_session(http, plan, datetime(2026, 10, 31, 22, 30, tzinfo=UTC), [("70", 5)])

    view = RecordsView.model_validate((await http.get(RECORDS)).json())

    assert [(x.month, x.workouts, x.volume_kg) for x in view.months] == [
        ("2026-11", 1, Decimal(350)),
        ("2026-10", 1, Decimal(300)),
    ]
    for month, volume in [("2026-10", 300), ("2026-11", 350)]:
        found = MonthPage.model_validate((await http.get(f"{MONTHS}/{month}")).json())
        assert (found.workouts, found.volume_kg) == (1, Decimal(volume))


@pytest.mark.parametrize("url", [RECORDS, f"{MONTHS}/2026-11"])
async def test_strangers_are_refused(api: httpx2.AsyncClient, url: str) -> None:
    response = await api.get(url)

    assert (response.status_code, response.json()["error"]["code"]) == (401, "not_signed_in")
