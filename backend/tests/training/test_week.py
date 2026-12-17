from datetime import date

from gymtracker.training.week import DayState, Planned, week

A = Planned("A", 0)
B = Planned("B", 2)
C = Planned("C", 4)
PLAN = [A, B, C]
SINCE = date(2026, 11, 1)

MON = date(2026, 12, 7)
TUE = date(2026, 12, 8)
WED = date(2026, 12, 9)
THU = date(2026, 12, 10)
FRI = date(2026, 12, 11)
SUN = date(2026, 12, 13)
NEXT_MON = date(2026, 12, 14)


def states(result_days: list[DayState]) -> dict[str, str]:
    return {d.id: d.state for d in result_days}


def test_own_day_first() -> None:
    w = week(PLAN, {}, WED, SINCE)
    assert w.offered == ["B"]
    assert states(w.days) == {"A": "waiting", "B": "today", "C": "upcoming"}
    assert w.next == ("C", FRI)


def test_waits_from_the_day_after() -> None:
    w = week(PLAN, {"A": MON}, THU, SINCE)
    assert states(w.days) == {"A": "done", "B": "waiting", "C": "upcoming"}
    assert w.offered == ["B"]
    assert w.next == ("C", FRI)


def test_oldest_waiting_first() -> None:
    w = week(PLAN, {}, THU, SINCE)
    assert w.offered == ["A"]
    assert states(w.days)["B"] == "waiting"


def test_waits_until_sunday_ends() -> None:
    w = week(PLAN, {"A": MON, "B": WED}, SUN, SINCE)
    assert w.offered == ["C"]
    assert w.next == ("A", NEXT_MON)


def test_monday_is_a_new_week() -> None:
    w = week(PLAN, {}, NEXT_MON, SINCE)
    assert w.offered == ["A"]
    assert "waiting" not in states(w.days).values()
    assert w.next == ("B", date(2026, 12, 16))


def test_done_early_is_done() -> None:
    w = week(PLAN, {"A": MON, "B": WED, "C": THU}, FRI, SINCE)
    assert w.offered == []
    assert w.days[2] == DayState("C", "done", THU)
    assert w.next == ("A", NEXT_MON)


def test_own_day_done_offers_the_waiting_one() -> None:
    w = week(PLAN, {"B": WED}, WED, SINCE)
    assert w.offered == ["A"]


def test_nothing_left() -> None:
    w = week(PLAN, {"A": MON}, TUE, SINCE)
    assert w.offered == []
    assert w.next == ("B", WED)


def test_started_midweek() -> None:
    w = week(PLAN, {}, THU, WED)
    assert states(w.days) == {"A": "open", "B": "waiting", "C": "upcoming"}
    assert w.offered == ["B"]


def test_start_day_counts() -> None:
    w = week(PLAN, {}, WED, WED)
    assert w.offered == ["B"]
    assert states(w.days)["A"] == "open"


def test_followed_from_none_counts_as_today() -> None:
    w = week(PLAN, {}, WED, None)
    assert states(w.days) == {"A": "open", "B": "today", "C": "upcoming"}
    assert w.offered == ["B"]


def test_two_on_one_day() -> None:
    w = week([A, Planned("D", 0), B], {}, MON, SINCE)
    assert w.offered == ["A", "D"]


def test_two_waiting_on_one_day_plan_order_breaks_the_tie() -> None:
    w = week([Planned("D", 0), A, B], {}, TUE, SINCE)
    assert w.offered == ["D"]


def test_workout_without_day() -> None:
    free = Planned("F", None)
    w = week([free, A], {}, TUE, SINCE)
    assert states(w.days)["F"] == "open"
    assert w.offered == ["A"]
    assert w.next == ("A", NEXT_MON)


def test_done_without_day_stays_done() -> None:
    w = week([Planned("F", None)], {"F": TUE}, TUE, SINCE)
    assert w.days == [DayState("F", "done", TUE)]


def test_no_days_at_all() -> None:
    w = week([Planned("F", None), Planned("G", None)], {}, TUE, SINCE)
    assert w.offered == []
    assert w.next is None
    assert week([], {}, TUE, SINCE).next is None
