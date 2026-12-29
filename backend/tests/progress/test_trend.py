"""Strength over time: pure functions of a training log, so the logs here are made by hand.

Most sets are single reps: the estimated max of one rep is the weight itself, which keeps the
sums readable. Every name and number is invented.
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from itertools import count
from uuid import uuid4

import pytest

from gymtracker.progress.bests import LoggedFact, SetFact
from gymtracker.progress.facts import SetFigures, best_set, records_of
from gymtracker.progress.log import Lift, LoggedSession, TrainingLog
from gymtracker.progress.periods import Period
from gymtracker.progress.plates_view import plates_view
from gymtracker.progress.queries import exercise_series
from gymtracker.progress.trend import (
    Pace,
    compare,
    exercise_page,
    first_latest,
    goal_and_pace,
    heaviest_per_session,
    lift_rows,
    main_lifts,
    most_improved,
    next_plate_of,
    pace,
    rep_bests,
    strength,
    strength_view,
)
from gymtracker.training.e1rm import epley

MON = date(2026, 11, 2)  # a Monday
ALL = Period(None, date(2026, 12, 23))
_ids = count()


def done(
    slug: str = "squat",
    kg: str | None = "100",
    reps: int | None = 1,
    *,
    side: str | None = None,
    seconds: int | None = None,
    meters: int | None = None,
) -> SetFact:
    return SetFact(
        id=str(next(_ids)),
        session=0,  # numbered by `log_of`
        slug=slug,
        side=side,  # type: ignore[arg-type]
        kg=None if kg is None else Decimal(kg),
        reps=reps,
        seconds=seconds,
        meters=meters,
    )


def timed(slug: str, seconds: int) -> SetFact:
    return done(slug, None, None, seconds=seconds)


def log_of(*sessions: tuple[date, Sequence[SetFact]]) -> TrainingLog:
    """A log of these (day, sets), given oldest first. Every set has its own position."""
    logged_sessions = []
    numbers: dict[str, list[int]] = {}  # per lift: the sessions it was in
    for index, (day, sets) in enumerate(sessions):
        session_id = uuid4()
        at = datetime(day.year, day.month, day.day, 12, tzinfo=UTC)
        logged = []
        for position, fact in enumerate(sets):
            seen = numbers.setdefault(fact.slug, [])
            if not seen or seen[-1] != index:
                seen.append(index)
            logged.append(
                LoggedFact(
                    fact=SetFact(**{**fact.__dict__, "session": len(seen) - 1}),
                    session_id=session_id,
                    day=day,
                    item_id="item",
                    set_index=position,
                    completed_at=at,
                    section_id=None,
                    started_at=at,
                    pain=None,
                )
            )
        logged_sessions.append(
            LoggedSession(
                index=index,
                id=session_id,
                day=day,
                weekday=day.weekday(),
                workout_id="day-a",
                workout_name="Day A",
                duration_s=None,
                predicted_s=None,
                times_known=True,
                sets=logged,
            )
        )
    facts = [x for session in logged_sessions for x in session.sets]
    lifts = {
        slug: Lift(
            slug=slug,
            name=slug.title(),
            equipment="barbell",
            primary=[],
            secondary=[],
            measure="weight_reps",
            pattern="",
            unilateral=False,
        )
        for slug in numbers
    }
    return TrainingLog(
        sessions=logged_sessions,
        lifts=lifts,
        records=records_of(facts),
        units="kg",
        today=ALL.last,
        held={},
    )


def daily(*sessions: Sequence[SetFact], start: date = MON) -> TrainingLog:
    """One session a day from `start`."""
    return log_of(*((start + timedelta(days=n), sets) for n, sets in enumerate(sessions)))


def singles(slug: str, *weights: str) -> list[list[SetFact]]:
    return [[done(slug, kg)] for kg in weights]


def figures(
    kg: str | None = None,
    reps: int | None = None,
    seconds: int | None = None,
    meters: int | None = None,
) -> SetFigures:
    return SetFigures(
        kg=None if kg is None else Decimal(kg), reps=reps, seconds=seconds, meters=meters
    )


# --- Best set and compare -----------------------------------------------------------------


def test_the_best_set_has_the_highest_estimated_max() -> None:
    heavy = done(kg="100", reps=5)  # 100 x (1 + 5/30) = 116.7
    many = done(kg="90", reps=12)  # 90 x (1 + 12/30) = 126
    bare = done(kg=None, reps=50)  # no weight: below every weighted set

    assert best_set([heavy, many, bare]) is many
    assert best_set([]) is None


@pytest.mark.parametrize(
    ("now", "before", "result"),
    [
        (done(kg="100", reps=5), done(kg="90", reps=12), "less"),  # 116.7 against 126
        (done(kg="90", reps=12), done(kg="100", reps=5), "better"),
        (done(kg="100", reps=5), done(kg="100", reps=5), "same"),
        (timed("plank", 40), timed("plank", 30), "better"),
        (timed("plank", 30), timed("plank", 40), "less"),
        (done(kg=None, reps=None, meters=30), done(kg=None, reps=None, meters=20), "better"),
        (done(kg=None, reps=12), done(kg=None, reps=12), "same"),
        (done(kg="0", reps=10), done(kg=None, reps=12), "less"),
        # From no weight to weight: the weight counts, not the fewer reps.
        (done(kg="5", reps=1), done(kg=None, reps=20), "better"),
    ],
)
def test_compare(now: SetFact, before: SetFact, result: str) -> None:
    assert compare(now, before) == result


# --- Main lifts ---------------------------------------------------------------------------


def test_main_lifts_are_the_four_weighted_ones_with_most_sets() -> None:
    sets = [
        *[done("row") for _ in range(2)],
        *[done("curl") for _ in range(2)],  # ties with row: by slug
        *[done("squat") for _ in range(5)],
        *[done("bench") for _ in range(3)],
        done("dip"),
        *[done("pushups", None, 10) for _ in range(9)],  # no weight: not a main lift
    ]
    log = log_of((MON, sets), (MON + timedelta(days=20), [done("dip") for _ in range(9)]))

    assert main_lifts(log, ALL) == ["dip", "squat", "bench", "curl"]
    # Only the sets of the period count, also for choosing.
    assert main_lifts(log, Period(MON, MON)) == ["squat", "bench", "curl", "row"]


def test_both_halves_of_a_one_sided_set_are_one_working_set() -> None:
    log = log_of((MON, [done("row", side="left"), done("row", side="right"), done(), done()]))
    facts = log.sessions[0].sets
    # The two halves share a position, as the app logs them.
    facts[1] = LoggedFact(**{**facts[1].__dict__, "set_index": facts[0].set_index})

    assert main_lifts(log, ALL) == ["squat", "row"]  # 2 sets against 1


# --- Strength percent ---------------------------------------------------------------------


def test_strength_is_the_last_three_against_the_first_three() -> None:
    log = daily(*singles("squat", "100", "100", "100", "110", "110", "110"))

    line = strength(log, ALL)

    assert line.percent == 10.0
    assert line.lifts == ["squat"]
    assert line.sessions_missing == 0


def test_getting_weaker_takes_the_average_below_zero() -> None:
    squat = singles("squat", "100", "100", "100", "110", "110", "110")  # +10 %
    bench = singles("bench", "100", "100", "100", "84", "84", "84")  # -16 %
    log = daily(*(a + b for a, b in zip(squat, bench, strict=True)))

    assert strength(log, ALL).percent == -3.0  # (10 - 16) / 2


def test_five_sessions_are_one_short() -> None:
    squat = singles("squat", "100", "100", "100", "110", "110", "110")
    bench = singles("bench", "50", "50", "50", "50", "50")
    log = daily(*(a + b for a, b in zip(squat, [*bench, []], strict=True)))

    line = strength(log, ALL)

    assert (line.percent, line.points, line.sessions_missing) == (None, [], 1)
    assert line.lifts == ["squat", "bench"]


def test_without_a_weighted_lift_six_sessions_are_missing() -> None:
    line = strength(daily([timed("plank", 30)], [done("pushups", None, 10)]), ALL)

    assert (line.percent, line.points, line.lifts, line.sessions_missing) == (None, [], [], 6)


def test_only_sessions_of_the_period_count() -> None:
    log = daily(*singles("squat", "50", "100", "100", "100", "110", "110", "110"))

    assert strength(log, Period(MON + timedelta(days=1), ALL.last)).percent == 10.0


def test_the_value_of_a_session_is_its_best_estimated_max() -> None:
    session = [done(kg="100", reps=1), done(kg="90", reps=10)]  # 90 x (1 + 10/30) = 120
    log = daily(*[[done(kg="100")]] * 3, session, session, session)

    assert strength(log, ALL).percent == 20.0


def test_a_one_sided_lift_takes_the_weaker_side_of_a_session() -> None:
    first = [done(kg="20", side="left"), done(kg="30", side="right")]  # value 20
    later = [done(kg="30", side="left"), done(kg="22", side="right")]  # value 22
    one_side = [done(kg="99", side="left")]  # no value
    both = [done(kg="22")]  # no side: counts for both
    log = daily(first, first, first, one_side, later, later, both)

    line = strength(log, ALL)

    assert (line.percent, line.sessions_missing) == (10.0, 0)  # 20 -> 22
    assert strength(daily(first, first, first, one_side, later, later), ALL).sessions_missing == 1


def test_a_weight_too_small_for_an_estimate_is_no_value() -> None:
    # 0.04 x (1 + 2/30) = 0.043, which rounds to 0.0: nothing to divide by.
    log = daily(*[[done(kg="0.04", reps=2)]] * 6)

    line = strength(log, ALL)

    assert (line.percent, line.sessions_missing) == (None, 6)
    assert most_improved(log, ALL) == []


def week(n: int, day: int) -> date:
    return MON + timedelta(weeks=n, days=day)


def test_each_week_shows_the_figure_at_its_end() -> None:
    log = log_of(
        (week(0, 0), [done()]),
        (week(0, 2), [done()]),
        (week(0, 4), [done()]),
        (week(1, 0), [done()]),
        (week(1, 6), [done(kg="110")]),  # a Sunday belongs to its week
        (week(2, 0), [done(kg="130")]),
    )

    line = strength(log, ALL)

    assert [p.week for p in line.points] == [week(0, 0), week(1, 0), week(2, 0)]
    # last three: 100 100 100 = 100; 100 100 110 = 103.33...; 100 110 130 = 113.33...
    assert [p.percent for p in line.points] == pytest.approx([0.0, 10 / 3, 40 / 3])
    assert line.percent == line.points[-1].percent


def test_the_line_starts_when_every_main_lift_has_three_and_skips_empty_weeks() -> None:
    log = log_of(
        (week(0, 0), [done(), done("bench")]),
        (week(0, 1), [done(), done("bench")]),
        (week(0, 2), [done()]),
        (week(1, 0), [done()]),  # bench still has two: no point
        (week(2, 0), [done(), done("bench")]),
        (week(3, 0), [done("plank", None, None, seconds=30)]),  # no main lift: no point
        (week(4, 0), [done(), done("bench")]),
        (week(4, 1), [done("bench")]),
        (week(4, 2), [done("bench")]),
    )

    line = strength(log, ALL)

    assert [p.week for p in line.points] == [week(2, 0), week(4, 0)]


def test_heaviest_per_session_is_the_weaker_side() -> None:
    log = daily(
        [done(kg="60", reps=5), done(kg="70", reps=2)],
        [done(kg="30", side="left"), done(kg="25", side="right"), done(kg="26", side="right")],
        [done(kg="40", side="left")],  # one side only
        [done(kg=None, reps=10)],  # no weight
    )

    assert heaviest_per_session(log.sessions, "squat") == [
        (MON, Decimal(70)),
        (MON + timedelta(days=1), Decimal(26)),
    ]
    assert heaviest_per_session(log.sessions, "bench") == []


# --- Most improved ------------------------------------------------------------------------


def test_most_improved_lists_the_six_that_rose_most() -> None:
    gains = {"a": "110", "b": "150", "c": "120", "d": "130", "e": "120", "f": "105", "g": "101"}
    others = {"level": "100", "down": "90"}
    first = [done(slug) for slug in [*gains, *others]] + [done("once")]
    second = [done(slug, kg) for slug, kg in {**gains, **others}.items()]
    log = daily(first, second)

    improved = most_improved(log, ALL)

    assert [(x.slug, x.percent) for x in improved] == [
        ("b", 50.0),
        ("d", 30.0),
        ("c", 20.0),  # ties by slug
        ("e", 20.0),
        ("a", 10.0),
        ("f", 5.0),
    ]
    assert improved[0].name == "B"
    assert (improved[0].first, improved[0].now) == (figures("100", 1), figures("150", 1))


def test_most_improved_takes_the_first_and_latest_of_the_period() -> None:
    log = daily(*singles("squat", "200", "100", "90", "120"))

    [squat] = most_improved(log, Period(MON + timedelta(days=1), ALL.last))

    assert squat.percent == 20.0  # 100 -> 120


def test_most_improved_shows_the_weaker_sides_sets() -> None:
    log = daily(
        [done(kg="20", side="left"), done(kg="30", side="right")],
        [done(kg="40", side="left"), done(kg="22", side="right")],
    )

    [row] = most_improved(log, ALL)

    assert (row.percent, row.first, row.now) == (10.0, figures("20", 1), figures("22", 1))


# --- First against latest, rows and results -----------------------------------------------


def test_timed_and_bodyweight_exercises_show_seconds_and_reps() -> None:
    log = daily(
        [timed("plank", 30), timed("plank", 40), done("pushups", None, 10)],
        [timed("plank", 45)],
        [done("dip", None, 5)],
    )

    view = strength_view(log, ALL)

    assert (view.line.percent, view.line.lifts, view.summary_lift) == (None, [], None)
    assert view.improved == []
    plank, dip, pushups = view.first_latest  # most sets first, then by slug
    assert (plank.slug, plank.name, plank.sessions, plank.result) == ("plank", "Plank", 2, "better")
    assert (plank.first, plank.now) == (figures(seconds=40), figures(seconds=45))
    assert (dip.slug, dip.sessions, dip.result) == ("dip", 1, "first")
    assert (pushups.first, pushups.now) == (figures(reps=10), figures(reps=10))
    assert [row.slug for row in view.lifts] == ["plank", "dip", "pushups"]


def test_first_latest_compares_within_the_period() -> None:
    log = daily(*singles("squat", "200", "100", "110", "90"))

    [row] = first_latest(log, Period(MON + timedelta(days=1), MON + timedelta(days=2)))

    assert (row.first, row.now) == (figures("100", 1), figures("110", 1))
    assert (row.sessions, row.result) == (2, "better")


def test_a_row_has_the_last_six_results_and_the_best_set_of_the_period() -> None:
    log = daily(*singles("squat", "100", "110", "110", "90", "95", "95", "96", "90"))

    [row] = lift_rows(log, ALL)

    assert (row.slug, row.name, row.best) == ("squat", "Squat", figures("110", 1))
    assert row.results == ["same", "less", "better", "same", "better", "less"]


def test_a_result_compares_with_the_session_before_the_period_too() -> None:
    log = daily(*singles("squat", "100", "90", "95"))

    [row] = lift_rows(log, Period(MON + timedelta(days=1), ALL.last))

    assert row.results == ["less", "better"]
    assert row.best == figures("95", 1)
    assert lift_rows(log, ALL)[0].results[0] == "first"


def test_the_best_of_a_row_is_over_both_sides() -> None:
    log = daily([done(kg="20", side="left"), done(kg="30", side="right")])

    assert lift_rows(log, ALL)[0].best == figures("30", 1)


def test_the_summary_is_the_first_main_lift() -> None:
    log = daily([done("pushups", None, 9), done("pushups", None, 9), done("bench")])

    assert strength_view(log, ALL).summary_lift == "bench"


# --- Rep bests ----------------------------------------------------------------------------


def rows(log: TrainingLog, p: Period = ALL, slug: str = "squat") -> list[tuple[int, int, int]]:
    """(reps, kg, days after MON)"""
    return [(r.reps, int(r.kg), (r.day - MON).days) for r in rep_bests(log, slug, p)]


def test_rep_bests_leave_out_rows_that_a_higher_count_has_too() -> None:
    log = daily(
        [done(kg="80", reps=6)],
        [done(kg="75", reps=8), done(kg="60", reps=12)],
        [done(kg="80", reps=6)],  # reached again: the day stays the first
    )

    # 1, 3, 5 and 6 reps: 80; 10 and 12: 60. Only the highest count of each weight stays.
    assert rows(log) == [(6, 80, 0), (8, 75, 1), (12, 60, 1)]


def test_rep_bests_have_these_nine_counts() -> None:
    # A set of exactly n reps for each count, lighter the more reps: every row is its own.
    lifted = [(1, 100), (3, 95), (5, 90), (6, 85), (8, 80), (10, 75), (12, 70), (15, 65), (20, 60)]
    log = daily([done(kg=str(kg), reps=reps) for reps, kg in lifted])

    assert rows(log) == [(reps, kg, 0) for reps, kg in lifted]


def test_rep_bests_of_the_period_with_the_first_day_in_it() -> None:
    log = daily([done(kg="100", reps=3)], [done(kg="80", reps=25)], [done(kg="80", reps=25)])

    # 20 stands for 20 or more.
    assert rows(log, Period(MON + timedelta(days=1), ALL.last)) == [(20, 80, 1)]
    assert rows(log) == [(3, 100, 0), (20, 80, 1)]


def test_rep_bests_of_a_one_sided_lift_need_both_sides() -> None:
    log = daily(
        [done(kg="22", reps=8, side="left"), done(kg="20", reps=5, side="right")],
        [done(kg="21", reps=5, side="right")],
    )

    # Up to 5 reps the weaker side is the right one, reaching 21 on day 2. Only the left side
    # has 6 or 8 reps.
    assert rows(log) == [(5, 21, 1)]


def test_rep_bests_without_weight_or_sets_are_empty() -> None:
    log = daily([done("pushups", None, 12)])

    assert rep_bests(log, "pushups", ALL) == []
    assert rep_bests(log, "squat", ALL) == []


# --- Pace ---------------------------------------------------------------------------------


def weekly(*weights: str) -> list[tuple[date, Decimal]]:
    return [(MON + timedelta(weeks=n), Decimal(kg)) for n, kg in enumerate(weights)]


def test_pace_is_the_weeks_to_the_goal_at_the_recent_slope() -> None:
    assert pace(weekly("70", "72.5", "75", "77.5"), Decimal(80)) == Pace(weeks=1)
    # A week and a bit is two weeks.
    assert pace(weekly("70", "72.5", "75", "77.5"), Decimal(81)) == Pace(weeks=2)


@pytest.mark.parametrize(
    "points",
    [
        weekly("70", "70", "70", "70"),
        weekly("75", "72.5", "70", "67.5"),
        weekly("70", "72.5", "75"),
        [(MON, Decimal(kg)) for kg in ("70", "71", "72", "73")],  # one day: no slope
        [],
    ],
    ids=["level", "falling", "three", "one-day", "none"],
)
def test_no_pace(points: list[tuple[date, Decimal]]) -> None:
    assert pace(points, Decimal(80)) is None


def test_pace_stops_at_a_year() -> None:
    points = weekly("1", "2", "3", "4")  # 1 a week

    assert pace(points, Decimal(56)) == Pace(weeks=52)
    assert pace(points, Decimal(57)) is None  # 53


def test_pace_starts_at_the_best_of_the_last_eight() -> None:
    # A 100 long ago, then a break, then eight sessions from 60 up by 2.5 a week to 77.5.
    after_the_break = [
        (MON + timedelta(weeks=20 + n), Decimal(60) + n * Decimal("2.5")) for n in range(8)
    ]
    points = [(MON, Decimal(100)), *after_the_break]

    assert pace(points, Decimal(110)) == Pace(weeks=13)  # (110 - 77.5) / 2.5
    assert pace(points, Decimal("77.5")) is None  # reached already


# --- Nothing ------------------------------------------------------------------------------


def test_an_empty_log_gives_empty_views() -> None:
    view = strength_view(log_of(), ALL)

    assert (view.improved, view.first_latest, view.lifts, view.summary_lift) == ([], [], [], None)
    assert (view.line.percent, view.line.points, view.line.sessions_missing) == (None, [], 6)
    assert rep_bests(log_of(), "squat", ALL) == []


# --- What the Strength screen says under its headline -------------------------------------


def test_workouts_are_those_with_a_working_set_of_the_whole_history() -> None:
    log = daily([done("squat", "60")], [], [done("squat", "60")])

    view = strength_view(log, Period(MON + timedelta(days=2), ALL.last))

    assert view.workouts == 2


def test_since_is_the_first_day_of_a_main_lift_in_the_period() -> None:
    """Push-ups have no weight, so they are not a main lift."""
    log = daily([done("squat", "60")], [done("pushups", None, 10)], [done("squat", "60")])

    view = strength_view(log, Period(MON + timedelta(days=1), ALL.last))

    assert view.since == MON + timedelta(days=2)


def test_without_a_main_lift_since_is_the_first_day_of_any() -> None:
    log = daily([done("pushups", None, 10)], [timed("plank", 30)])

    assert strength_view(log, ALL).since == MON


def test_a_period_without_a_workout_has_no_since() -> None:
    log = daily([done("squat", "60")])

    assert strength_view(log, Period(ALL.last, ALL.last)).since is None


def test_a_held_lift_has_no_goal_and_no_pace() -> None:
    log = log_of(
        *(
            (MON + timedelta(weeks=n), [done("squat", kg)])
            for n, kg in enumerate(["70", "72.5", "75", "77.5"])
        )
    )
    held = replace(log, held={"squat": "pain"})

    goal, weeks = goal_and_pace(log, "squat", next_plate_of(log, "squat"))

    assert goal is not None and weeks == 1
    assert goal_and_pace(held, "squat", next_plate_of(held, "squat")) == (None, None)


# --- A lift's sessions --------------------------------------------------------------------


def session_values(log: TrainingLog, p: Period = ALL) -> list[tuple[str, str, bool]]:
    """(estimated max, heaviest, best) of each of the squat's sessions, as its page gives them."""
    logged = [x for session in log.sessions for x in session.sets]
    series = exercise_series(logged, None, log.records, p.first, p.last)
    return [
        (str(s.e1rm_kg), str(s.heaviest_kg), s.best)
        for s in exercise_page(log, "squat", p, series).sessions
    ]


def sides(left: str, right: str, reps: int = 1) -> list[SetFact]:
    return [done(kg=left, reps=reps, side="left"), done(kg=right, reps=reps, side="right")]


def test_a_session_of_uneven_sides_is_worth_its_weaker_side() -> None:
    [(e1rm, heaviest, _)] = session_values(daily(sides("24", "22", reps=10)))

    assert (e1rm, heaviest) == (str(epley(Decimal(22), 10)), "22")


def test_a_session_of_one_side_only_has_no_figures() -> None:
    log = daily([done(kg="20", side="left")], [done(kg="25", side="left")])

    assert session_values(log) == [("None", "None", False)] * 2


def test_a_set_without_a_side_counts_for_both() -> None:
    log = daily([done(kg="20"), *sides("22", "24")])

    [(e1rm, heaviest, _)] = session_values(log)

    assert (Decimal(e1rm), heaviest) == (Decimal(22), "22")


def test_weight_without_reps_gives_no_figures() -> None:
    log = daily([done(kg="10", reps=None, seconds=40)], [done(kg="12", reps=None, seconds=40)])

    assert session_values(log) == [("None", "None", False)] * 2


def test_a_record_marks_a_session_only_at_the_new_best() -> None:
    # Day two takes the best from 20 to 25 with its right side, but is worth 20.
    log = daily(sides("25", "20"), sides("20", "25"), sides("30", "30"))

    assert [(kg, best) for _, kg, best in session_values(log)] == [
        ("20", False),
        ("20", False),
        ("30", True),
    ]
    # The best before the period counts, and the plates view marks the same points.
    period = Period(MON + timedelta(days=1), ALL.last)
    assert [best for _, _, best in session_values(log, period)] == [False, True]
    assert [point.record for point in plates_view(log, period, "squat").points] == [False, True]


# --- A lift's best and whether it has plates ------------------------------------------------


def best_and_plate(log: TrainingLog, slug: str = "squat") -> tuple[SetFigures | None, bool]:
    """What the exercise page is told of the lift's whole history."""
    series = exercise_series(
        [x for session in log.sessions for x in session.sets], None, log.records, None, None
    )
    page = exercise_page(log, slug, ALL, series)
    return page.best, page.has_plate


def test_the_best_of_a_weighted_lift_is_its_heaviest_weight() -> None:
    log = daily([done(kg="80", reps=1)], [done(kg="75", reps=12)])

    assert best_and_plate(log) == (figures("80"), True)


def test_the_best_of_a_one_sided_lift_is_the_weaker_sides() -> None:
    log = daily(sides("30", "20"), sides("22", "25"))

    assert best_and_plate(log) == (figures("25"), True)


def test_one_side_only_has_no_plate_and_its_best_set() -> None:
    log = daily([done(kg="20", reps=5, side="left")])

    assert best_and_plate(log) == (figures("20", 5), False)


def test_a_lift_without_weight_has_its_most_reps_or_longest_time() -> None:
    reps = daily([done("squat", None, 8)], [done("squat", None, 12)])
    held = daily([timed("squat", 30)], [timed("squat", 40)])

    assert best_and_plate(reps) == (figures(reps=12), False)
    assert best_and_plate(held) == (figures(seconds=40), False)


def test_equipment_without_plates_has_none_even_with_weight() -> None:
    log = daily([done(kg="10", reps=5)])
    squat = replace(log.lifts["squat"], equipment="body only")

    assert best_and_plate(replace(log, lifts={"squat": squat})) == (figures("10"), False)


def test_a_held_lift_keeps_its_best_and_its_plates() -> None:
    log = replace(daily([done(kg="70")], [done(kg="75")]), held={"squat": "deload"})

    assert best_and_plate(log) == (figures("75"), True)


def test_a_lift_never_done_has_no_best() -> None:
    assert best_and_plate(daily([done("row", "20")])) == (None, False)
