"""The wall of every set: pure functions of a training log, so the logs here are made by hand.

Every name and number is invented.
"""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

from gymtracker.progress.bests import SetFact
from gymtracker.progress.facts import stacks_of
from gymtracker.progress.log import Lift, TrainingLog
from gymtracker.progress.periods import Period, period
from gymtracker.progress.wall import Balance, WallView, wall
from progress.test_trend import ALL, MON, done, log_of, timed

# slug: (main muscles, helping muscles, pattern)
LIBRARY: dict[str, tuple[list[str], list[str], str]] = {
    "squat": (["quadriceps"], ["glutes", "hamstrings"], "push"),
    "lunge": (["quadriceps", "glutes"], [], "push"),
    "deadlift": (["hamstrings", "glutes"], ["quadriceps"], "pull"),
    "row": (["middle back"], ["biceps", "lats"], "pull"),
    "curl": (["biceps"], ["forearms"], "pull"),
    "plank": (["abdominals"], [], "static"),
    "sled": ([], [], ""),  # its library row is gone
}


def library_log(*sessions: tuple[date, list[SetFact]]) -> TrainingLog:
    log = log_of(*sessions)
    lifts: dict[str, Lift] = {}
    for slug, lift in log.lifts.items():
        primary, secondary, pattern = LIBRARY[slug]
        lifts[slug] = replace(lift, primary=primary, secondary=secondary, pattern=pattern)
    return replace(log, lifts=lifts)


def paired(log: TrainingLog, session: int, first: int) -> TrainingLog:
    """The sets at `first` and after it in that session become the two halves of one set."""
    sets = list(log.sessions[session].sets)
    sets[first + 1] = replace(sets[first + 1], set_index=sets[first].set_index)
    sessions = list(log.sessions)
    sessions[session] = replace(sessions[session], sets=sets)
    return replace(log, sessions=sessions)


def weeks_of(view: WallView) -> list[tuple[date, Decimal]]:
    return [(week.week, week.volume_kg) for week in view.weeks]


def muscles_of(view: WallView) -> list[tuple[str, Decimal]]:
    return [(row.muscle, row.sets) for row in view.muscles]


def test_every_set_is_a_block_and_every_workout_a_stack() -> None:
    log = library_log(
        (MON, [done("squat", "100", 5), done("row", "40", 10), done("squat", "100", 5)]),
        (MON + timedelta(days=2), [done("squat", "100", 5)]),
    )

    view = wall(log, ALL, None)

    assert (view.sets, view.volume_kg) == (4, Decimal(1900))  # 500 + 400 + 500 + 500
    first, second = view.stacks
    assert (first.session_id, first.date, first.workout_name) == (log.sessions[0].id, MON, "Day A")
    assert first.lifts == ["squat", "row", "squat"]  # in the order done
    assert first.blocks == [False, False, False]
    assert (second.date, second.lifts) == (MON + timedelta(days=2), ["squat"])


def test_a_one_sided_set_is_one_block_and_both_halves_are_lifted() -> None:
    log = library_log(
        (
            MON,
            [
                done("row", "20", 10, side="left"),
                done("row", "22", 8, side="right"),
                done("squat", "100", 1),
            ],
        )
    )

    view = wall(paired(log, 0, 0), ALL, "row")

    assert view.stacks[0].lifts == ["row", "squat"]
    assert view.stacks[0].blocks == [False, False]
    assert (view.sets, view.lift_sets) == (2, 1)
    assert view.volume_kg == Decimal(476)  # 200 + 176 + 100
    assert dict(muscles_of(view))["middle back"] == 1
    assert (view.balance.push, view.balance.pull) == (1, 1)


def test_records_are_brass_also_when_the_earlier_best_is_before_the_period() -> None:
    log = library_log(
        (date(2025, 10, 6), [done("squat", "100")]),
        (date(2026, 12, 14), [done("squat", "90"), done("squat", "105")]),
    )

    view = wall(log, period("4w", log.today), None)

    [stack] = view.stacks
    assert stack.blocks == [False, True]


def test_a_block_is_brass_if_either_half_is_a_record() -> None:
    log = library_log(
        (MON, [done("row", "20", side="left"), done("row", "20", side="right")]),
        (
            MON + timedelta(days=2),
            [done("row", "25", side="left"), done("row", "25", side="right")],
        ),
    )
    log = paired(paired(log, 0, 0), 1, 0)
    assert len(log.records) == 1  # one half carries the record

    view = wall(log, ALL, None)

    assert [stack.blocks for stack in view.stacks] == [[False], [True]]
    # The same blocks as Today draws.
    facts = [x for session in log.sessions for x in session.sets]
    names = {session.id: session.workout_name for session in log.sessions}
    today = stacks_of(facts, names, 10, log.records)
    assert [stack.blocks for stack in view.stacks] == [stack.blocks for stack in today]


def test_two_workouts_on_a_day_are_two_stacks_and_one_without_a_set_is_none() -> None:
    log = library_log(
        (MON, [done("squat")]),
        (MON, [done("curl")]),
        (MON + timedelta(days=1), []),
    )

    view = wall(log, ALL, None)

    assert [(stack.date, stack.lifts) for stack in view.stacks] == [
        (MON, ["squat"]),
        (MON, ["curl"]),
    ]


def test_weeks_keep_one_without_weight_and_leave_out_one_without_training() -> None:
    log = library_log(
        (MON, [done("squat", "100", 5)]),
        (MON + timedelta(days=6), [done("squat", "100", 1)]),  # the Sunday of that week
        (MON + timedelta(weeks=2), [timed("plank", 40)]),
        (MON + timedelta(weeks=3), []),  # a workout with warm-ups only
        (MON + timedelta(weeks=4, days=2), [done("squat", "100", 2)]),
    )

    view = wall(log, ALL, None)

    assert weeks_of(view) == [
        (MON, Decimal(600)),
        (MON + timedelta(weeks=2), Decimal(0)),
        (MON + timedelta(weeks=4), Decimal(200)),
    ]


def test_a_set_without_weight_counts_but_nothing_is_lifted() -> None:
    log = library_log((MON, [timed("plank", 40)]))

    view = wall(log, ALL, None)

    assert (view.sets, view.volume_kg) == (1, Decimal(0))
    assert view.weeks == []
    assert view.stacks[0].lifts == ["plank"]
    assert muscles_of(view) == [("abdominals", Decimal(1))]


def test_a_helping_muscle_counts_half_and_the_most_trained_come_first() -> None:
    log = library_log((MON, [done("squat"), done("squat"), done("row"), done("curl")]))

    view = wall(log, ALL, None)

    assert muscles_of(view) == [
        ("quadriceps", Decimal(2)),
        ("biceps", Decimal("1.5")),  # 1 from the curl, 0.5 from the row
        ("glutes", Decimal(1)),  # equal sets go by name
        ("hamstrings", Decimal(1)),
        ("middle back", Decimal(1)),
        ("forearms", Decimal("0.5")),
        ("lats", Decimal("0.5")),
    ]


def test_balance_counts_push_pull_and_the_two_sides_of_the_legs() -> None:
    sets = [done("squat"), done("squat"), done("lunge"), done("deadlift"), done("row")]

    view = wall(library_log((MON, sets)), ALL, None)

    # The lunge is front and back; the deadlift's two back muscles count it once; helping
    # muscles count for neither.
    assert view.balance == Balance(push=3, pull=2, front=3, back=2)


def test_a_lift_without_a_library_row_is_only_counted_and_weighed() -> None:
    view = wall(library_log((MON, [done("sled", "50", 2)])), ALL, "sled")

    assert (view.sets, view.volume_kg, view.lift_sets) == (1, Decimal(100), 1)
    assert view.muscles == []
    assert view.balance == Balance(push=0, pull=0, front=0, back=0)


def test_only_the_period_is_on_the_wall() -> None:
    log = library_log(
        (date(2026, 11, 2), [done("squat", "100", 5)]),
        (date(2026, 12, 14), [done("curl", "20", 10)]),
    )

    view = wall(log, Period(date(2026, 11, 30), log.today), "squat")

    assert (view.sets, view.volume_kg, view.lift_sets) == (1, Decimal(200), 0)
    assert [stack.lifts for stack in view.stacks] == [["curl"]]
    assert weeks_of(view) == [(date(2026, 12, 14), Decimal(200))]
    assert [muscle for muscle, _ in muscles_of(view)] == ["biceps", "forearms"]
    assert view.balance == Balance(push=0, pull=1, front=0, back=0)


def test_a_chosen_lift_only_adds_its_count() -> None:
    log = library_log((MON, [done("squat"), done("curl"), done("squat")]))

    everything, chosen = wall(log, ALL, None), wall(log, ALL, "squat")

    assert (everything.lift_sets, chosen.lift_sets) == (None, 2)
    assert chosen.model_copy(update={"lift_sets": None}) == everything


def test_the_wall_of_an_empty_log() -> None:
    assert wall(library_log(), ALL, None) == WallView(
        sets=0,
        volume_kg=Decimal(0),
        stacks=[],
        weeks=[],
        muscles=[],
        balance=Balance(push=0, pull=0, front=0, back=0),
        lift_sets=None,
    )
