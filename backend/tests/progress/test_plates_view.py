"""The Plates view: a pure function of a training log, so the logs here are made by hand.

Most sets are single reps of an invented barbell lift: a plate every 10 kg above the first
session's weight. Every name and number is invented.
"""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

from gymtracker.progress.goals import LiftGoal
from gymtracker.progress.log import TrainingLog
from gymtracker.progress.periods import Period
from gymtracker.progress.plates_view import PlatesView, Road, plates_view
from progress.test_trend import ALL, MON, daily, done, log_of, singles, timed

TODAY = ALL.last  # 23 December 2026


def week(n: int) -> date:
    return MON + timedelta(weeks=n)


def weekly(slug: str, *weights: str) -> TrainingLog:
    return log_of(*((week(n), [done(slug, kg)]) for n, kg in enumerate(weights)))


def with_equipment(log: TrainingLog, slug: str, equipment: str) -> TrainingLog:
    return replace(log, lifts={**log.lifts, slug: replace(log.lifts[slug], equipment=equipment)})


def values(*found: object) -> tuple[object, ...]:
    """For comparing Decimals with plain numbers, which compare equal."""
    return found


def goal_of(road: Road | None) -> LiftGoal:
    assert road is not None and road.goal is not None
    return road.goal


def road_slug(view: PlatesView) -> str | None:
    return view.road.slug if view.road else None


def points_of(view: PlatesView) -> list[tuple[object, ...]]:
    return [(point.day, point.kg, point.record) for point in view.points]


def collection(view: PlatesView) -> list[tuple[object, ...]]:
    return [(p.family, p.value, p.slug, p.won_on) for p in view.plates]


def months_of(view: PlatesView) -> list[tuple[str, int]]:
    return [(row.month, row.count) for row in view.months]


def coming_of(view: PlatesView) -> list[tuple[object, ...]]:
    return [(g.family, g.next, g.now, g.to_go, g.fraction) for g in view.coming]


# --- The road -----------------------------------------------------------------------------


def test_the_road_runs_from_the_last_plate_to_the_one_after_next() -> None:
    log = weekly("squat", "62.5", "70", "72.5", "75", "70")

    view = plates_view(log, ALL, None)

    road = view.road
    assert road is not None
    assert (road.slug, road.name) == ("squat", "Squat")
    assert road.last is not None
    assert values(road.last.value, road.last.won_on) == (70, week(1))
    assert values(goal_of(road).next, goal_of(road).now, goal_of(road).to_go) == (80, 75, 5)
    assert goal_of(road).fraction == 0.5  # 75 between 70 and 80
    assert road.far == 90
    # A line of 2 kg a week through the five sessions: 5 kg to go from the best.
    assert road.pace_weeks == 3
    assert view.ladder == [70, 80]
    assert points_of(view) == [
        (week(0), Decimal("62.5"), False),
        (week(1), Decimal(70), True),
        (week(2), Decimal("72.5"), True),
        (week(3), Decimal(75), True),
        (week(4), Decimal(70), False),
    ]


def test_before_the_first_plate_there_is_no_last_one() -> None:
    view = plates_view(weekly("squat", "62.5", "65"), ALL, None)

    assert view.road is not None
    assert view.road.last is None
    assert values(goal_of(view.road).next, view.road.far, view.road.pace_weeks) == (70, 80, None)
    assert view.ladder == [70]


def test_the_last_plate_is_the_highest_of_several_won_at_once() -> None:
    view = plates_view(weekly("squat", "62.5", "85"), ALL, None)

    assert view.road is not None and view.road.last is not None
    assert view.road.last.value == 80
    assert view.ladder == [70, 80, 90]


def test_the_points_take_the_weaker_side() -> None:
    log = daily(
        [done("row", "20", side="left"), done("row", "22", side="right")],
        [done("row", "24", side="left")],  # one side only: no value
    )

    view = plates_view(with_equipment(log, "row", "dumbbell"), ALL, "row")

    assert points_of(view) == [(MON, Decimal(20), False)]


def test_a_point_below_the_best_is_not_marked_as_a_record() -> None:
    """Each side has its own best: on day 2 the right one takes the lift to 25 kg, but the
    session's own weaker side is 22."""
    log = daily(
        [done("row", "30", side="left"), done("row", "20", side="right")],
        [done("row", "22", side="left"), done("row", "25", side="right")],
        [done("row", "30", side="left"), done("row", "30", side="right")],
    )

    view = plates_view(with_equipment(log, "row", "dumbbell"), ALL, "row")

    assert points_of(view) == [
        (MON, Decimal(20), False),
        (MON + timedelta(days=1), Decimal(22), False),
        (MON + timedelta(days=2), Decimal(30), True),
    ]


def test_the_road_takes_nothing_from_another_lift() -> None:
    log = daily(
        [done("squat", "60"), done("curl", "8")],
        [done("squat", "80"), done("curl", "17")],
        [done("squat", "90"), done("curl", "17")],  # a record of the squat only
    )

    view = plates_view(with_equipment(log, "curl", "dumbbell"), ALL, "curl")

    road = view.road
    assert road is not None and road.last is not None
    # Dumbbells: every 2 kg to 10, then every 5.
    assert values(road.last.value, goal_of(road).next, road.far) == (15, 20, 25)
    assert view.ladder == [10, 15, 20]
    assert [point.record for point in view.points] == [False, True, False]


def test_a_lift_without_plates_has_no_road() -> None:
    log = daily([done("pullup", "10"), done("squat", "60")], [done("pullup", "20")])
    log = with_equipment(log, "pullup", "body only")

    view = plates_view(log, ALL, "pullup")

    assert (view.road, view.ladder, view.points) == (None, [], [])
    assert view.no_road == "unweighted"  # even with a weight logged
    assert [values(*p[:2]) for p in collection(view)] == [("workouts", 1)]
    assert months_of(view) == [("2026-11", 1)]
    assert [g.family for g in view.coming] == ["workouts", "lifted"]


def test_a_lift_with_only_one_side_logged_has_no_road_yet() -> None:
    log = daily([done("row", "20", side="left")])

    view = plates_view(log, ALL, "row")

    assert (view.road, view.ladder, view.points) == (None, [], [])
    assert view.no_road == "one_side"


def test_a_lift_never_done_with_weight_says_so() -> None:
    log = daily([done("squat", None, 10)])

    assert plates_view(log, ALL, "squat").no_road == "unweighted"


def test_a_road_or_no_lift_to_speak_of_needs_no_reason() -> None:
    assert plates_view(weekly("squat", "60"), ALL, "squat").no_road is None
    bodyweight = daily([done("squat", None, 10)])
    assert plates_view(bodyweight, ALL, None).no_road is None  # none was chosen


def test_a_lift_never_trained_has_no_road() -> None:
    view = plates_view(weekly("squat", "60"), ALL, "bench")

    assert (view.road, view.ladder, view.points) == (None, [], [])
    assert view.no_road is None


def test_only_bodyweight_and_timed_sets_leave_only_workouts_coming() -> None:
    log = daily([done("pushups", None, 10), timed("plank", 30)])
    log = with_equipment(with_equipment(log, "pushups", "body only"), "plank", "body only")

    view = plates_view(log, ALL, None)

    assert (view.road, view.ladder, view.points) == (None, [], [])
    assert [values(*p[:2]) for p in collection(view)] == [("workouts", 1)]
    assert coming_of(view) == [("workouts", 5, 1, 4, 0.0)]


def test_a_chosen_lift_keeps_its_road_in_a_period_without_it() -> None:
    log = weekly("squat", "60", "75")

    view = plates_view(log, Period(TODAY, TODAY), "squat")

    assert view.road is not None and view.road.last is not None
    assert values(goal_of(view.road).next, view.road.last.value) == (80, 70)
    assert view.ladder == [70, 80]
    assert view.points == []


# --- Which lift the road shows ------------------------------------------------------------


def two_lifts(squat_day: date, bench_day: date) -> TrainingLog:
    """Both start at 60; squat is at 62 (a fifth of the way), bench at 68 (four fifths)."""
    sessions = [
        (squat_day - timedelta(days=1), [done("squat", "60")]),
        (bench_day - timedelta(days=1), [done("bench", "60")]),
        (squat_day, [done("squat", "62")]),
        (bench_day, [done("bench", "68")]),
    ]
    return log_of(*sorted(sessions, key=lambda session: session[0]))


def test_the_road_is_the_closest_plate_among_lifts_of_the_last_8_weeks() -> None:
    old = TODAY - timedelta(days=57)
    recent = TODAY - timedelta(days=56)

    assert road_slug(plates_view(two_lifts(recent, recent), ALL, None)) == "bench"
    assert road_slug(plates_view(two_lifts(recent, old), ALL, None)) == "squat"
    # Nothing recent: the closest of all.
    assert road_slug(plates_view(two_lifts(old, old), ALL, None)) == "bench"


def test_the_period_does_not_change_which_lift_the_road_shows() -> None:
    old = TODAY - timedelta(days=100)

    view = plates_view(two_lifts(old, old), Period(TODAY, TODAY), None)

    assert road_slug(view) == "bench"
    assert view.points == []


def test_a_recent_lift_without_a_road_does_not_hide_the_older_ones() -> None:
    log = log_of(
        (TODAY - timedelta(days=90), [done("squat", "60")]),
        (TODAY, [done("pushups", None, 10)]),
    )

    view = plates_view(with_equipment(log, "pushups", "body only"), ALL, None)

    assert road_slug(view) == "squat"


def test_a_tie_goes_to_the_lift_logged_first() -> None:
    log = daily([done("row", "60"), done("bench", "60")], [done("bench", "65"), done("row", "65")])

    assert road_slug(plates_view(log, ALL, None)) == "row"
    assert road_slug(plates_view(log, ALL, "bench")) == "bench"


# --- The collection, the months and what else is coming -----------------------------------


def test_the_collection_holds_every_plate_newest_first() -> None:
    log = log_of(
        (week(0), [done("squat", "60", 5)]),
        (week(1), [done("squat", "80", 50) for _ in range(3)]),  # 12 000 kg at once
    )

    view = plates_view(log, ALL, None)

    assert collection(view) == [
        ("weight", 80, "squat", week(1)),
        ("weight", 70, "squat", week(1)),
        ("lifted", 10, None, week(1)),
        ("workouts", 1, None, week(0)),
    ]
    assert view.plates[0].name == "Squat"
    # 2 workouts, a quarter of the way from 1 to 5; 12.3 t, from 10 to 25.
    assert coming_of(view) == [
        ("workouts", 5, 2, 3, 0.25),
        ("lifted", 25, Decimal("12.3"), Decimal("12.7"), 0.1533),
    ]
    assert [(g.slug, g.name) for g in view.coming] == [(None, None), (None, None)]


def test_months_count_the_plates_of_the_period_with_gaps_as_zero() -> None:
    log = log_of(
        (date(2025, 12, 1), [done("squat", "60")]),  # the first workout
        (date(2026, 2, 2), [done("squat", "80")]),  # 70 and 80
    )

    everything = plates_view(log, ALL, None)
    cut = plates_view(log, Period(date(2026, 1, 1), TODAY), None)

    assert months_of(everything) == [("2025-12", 1), ("2026-01", 0), ("2026-02", 2)]
    assert months_of(cut) == [("2026-02", 2)]  # none before the first with a plate
    assert collection(cut) == collection(everything)
    assert len(cut.plates) == 3
    assert months_of(plates_view(log, Period(date(2026, 3, 2), TODAY), None)) == []


def test_the_last_month_is_there_with_a_plate_on_its_first_day() -> None:
    log = log_of(
        (date(2026, 11, 2), [done("squat", "60")]),
        (date(2026, 12, 1), [done("squat", "70")]),
    )

    assert months_of(plates_view(log, ALL, None)) == [("2026-11", 1), ("2026-12", 1)]


def test_a_workout_without_a_working_set_is_not_counted() -> None:
    log = log_of((week(0), [done("squat", "60")]), (week(1), []))

    assert coming_of(plates_view(log, ALL, None))[0] == ("workouts", 5, 1, 4, 0.0)


def test_pounds() -> None:
    """135 and 150 lb as the phone sends them: plates every 20 lb, points still in kg."""
    log = replace(weekly("squat", "61.235", "68.039"), units="lb")

    view = plates_view(log, ALL, None)

    assert view.road is not None and view.road.last is not None
    assert values(view.road.last.value, goal_of(view.road).next, view.road.far) == (140, 160, 180)
    assert goal_of(view.road).to_go == 10
    assert view.ladder == [140, 160]
    assert [point.kg for point in view.points] == [Decimal("61.235"), Decimal("68.039")]
    # 129.274 kg is 285 lb: 0.1425 tons of 2000 lb, rounded to 0.143.
    assert values(*coming_of(view)[1][:3]) == ("lifted", 10, Decimal("0.143"))


def test_an_empty_log_has_only_the_first_workout_coming() -> None:
    view = plates_view(log_of(), ALL, None)

    assert (view.road, view.ladder, view.points, view.plates, view.months) == (None, [], [], [], [])
    assert coming_of(view) == [("workouts", 1, 0, 1, 0.0)]


def test_a_single_session_of_singles_is_enough_for_a_road() -> None:
    log = daily(*singles("squat", "100"))

    view = plates_view(log, ALL, None)

    assert view.road is not None
    assert values(goal_of(view.road).next, goal_of(view.road).fraction, view.road.far) == (
        110,
        0.0,
        120,
    )


# --- Held lifts (spec §5.3) ---------------------------------------------------------------


def held(log: TrainingLog, *slugs: str) -> TrainingLog:
    return replace(log, held=dict.fromkeys(slugs, "pain"))


def test_a_held_lift_keeps_its_road_without_goal_and_pace() -> None:
    log = weekly("squat", "62.5", "70", "72.5", "75", "70")

    open_view = plates_view(log, ALL, "squat")
    view = plates_view(held(log, "squat"), ALL, "squat")

    assert view.road is not None and open_view.road is not None
    assert (view.road.held, view.road.goal, view.road.pace_weeks) == ("pain", None, None)
    assert values(view.road.next, view.road.now, view.road.far) == (80, 75, 90)
    assert open_view.road.held is None
    assert values(open_view.road.next, open_view.road.now) == (80, 75)
    assert view.road.last == open_view.road.last
    assert (view.ladder, view.points) == (open_view.ladder, open_view.points)


def test_the_road_passes_over_a_held_lift() -> None:
    log = two_lifts(TODAY, TODAY)

    assert road_slug(plates_view(held(log, "bench"), ALL, None)) == "squat"


def test_an_old_lift_is_shown_rather_than_a_recent_held_one() -> None:
    log = two_lifts(TODAY - timedelta(days=100), TODAY)

    assert road_slug(plates_view(held(log, "bench"), ALL, None)) == "squat"


def test_with_every_lift_held_the_road_is_the_closest_of_all() -> None:
    log = two_lifts(TODAY, TODAY)

    view = plates_view(held(log, "squat", "bench"), ALL, None)

    assert road_slug(view) == "bench"
    assert view.road is not None and view.road.goal is None
