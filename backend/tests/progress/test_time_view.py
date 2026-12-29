"""Time: how long workouts, the gaps between sets and the sections take. The rules run on logs
made by hand (see `test_trend.py`); the loader and the route run on a real database. Every name
and number is invented.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest

from conftest import FakeClock, SignedInClient
from gymtracker.db.engine import user_db
from gymtracker.progress.log import LoggedSection, TrainingLog, load_section_times
from gymtracker.progress.periods import Period, period
from gymtracker.progress.time_view import (
    SectionTime,
    SetGap,
    TimedWorkout,
    TimeView,
    UsualLength,
    time_view,
)
from progress.test_trend import done, log_of
from workouts_support import (
    MONDAY,
    SQUAT,
    counted_queries,
    create_plan,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

TODAY = date(2026, 12, 16)
START = datetime(2026, 12, 2, 18, 0, tzinfo=UTC)
ALL = period("all", TODAY)

# One set: the lift, the item, its set_index, and when it was done, in seconds from the start.
Set = tuple[str, str, int, float]


def lift(slug: str, *ends: float, item: str | None = None) -> list[Set]:
    """Sets 0, 1, 2 ... of one item, done at these seconds."""
    return [(slug, item or slug, index, end) for index, end in enumerate(ends)]


def every(slug: str, seconds: float, count: int = 6, item: str | None = None) -> list[Set]:
    """`count` sets with the same gap, so `count - 1` gaps."""
    return lift(slug, *(seconds * n for n in range(count)), item=item)


@dataclass
class Workout:
    sets: Sequence[Set] = (("squat", "squat", 0, 0),)
    actual: int | None = 3600
    predicted: int | None = 3600
    name: str = "Day A"
    day: date = date(2026, 12, 2)


def log_with(*workouts: Workout) -> TrainingLog:
    """These workouts, given oldest first."""
    log = log_of(*((w.day, [done(slug) for slug, _, _, _ in w.sets]) for w in workouts))
    sessions = [
        replace(
            session,
            duration_s=w.actual,
            predicted_s=w.predicted,
            workout_name=w.name,
            sets=[
                replace(x, item_id=item, set_index=index, completed_at=START + timedelta(seconds=s))
                for x, (_, item, index, s) in zip(session.sets, w.sets, strict=True)
            ],
        )
        for session, w in zip(log.sessions, workouts, strict=True)
    ]
    return replace(log, sessions=sessions, today=TODAY)


def view_of(*workouts: Workout, p: Period = ALL) -> TimeView:
    return time_view(log_with(*workouts), {}, p, None)


def sections_view(*workouts: Sequence[tuple[str | None, float]]) -> list[SectionTime]:
    """The sections of workouts that had these (name, seconds)."""
    log = log_with(*(Workout() for _ in workouts))
    times = {
        session.id: [LoggedSection(name, seconds) for name, seconds in found]
        for session, found in zip(log.sessions, workouts, strict=True)
    }
    return time_view(log, times, ALL, None).sections


def lengths(view: TimeView) -> list[int]:
    return [w.actual_s for w in view.workouts]


# --- Workouts -----------------------------------------------------------------------------


def test_each_workout_with_its_length_and_prediction_oldest_first() -> None:
    log = log_with(
        Workout(actual=3000, predicted=None, day=date(2026, 12, 1)),
        Workout(actual=3300, predicted=3200, name="Day B"),
    )

    view = time_view(log, {}, ALL, None)

    first, second = log.sessions
    assert view.workouts == [
        TimedWorkout(
            session_id=first.id,
            day=date(2026, 12, 1),
            workout_name="Day A",
            actual_s=3000,
            predicted_s=None,
        ),
        TimedWorkout(
            session_id=second.id,
            day=date(2026, 12, 2),
            workout_name="Day B",
            actual_s=3300,
            predicted_s=3200,
        ),
    ]


def test_within_five_minutes_either_way_of_those_with_a_prediction() -> None:
    view = view_of(
        *(Workout(actual=a) for a in (3299, 3300, 3900, 3901, 3600)),
        Workout(actual=3600, predicted=None),
    )

    assert (view.within, view.predicted) == (3, 5)


@pytest.mark.parametrize(
    ("actual", "predicted"),
    [
        (None, 3600),  # no end
        (0, 3600),
        (-60, 3600),
        (14 * 3600, 3600),  # left open for a night
        (4 * 3600 + 1, 4800),
        (4 * 3600 + 1, None),  # no prediction: over four hours is enough
    ],
)
def test_a_workout_without_a_real_length_is_left_out_of_everything(
    actual: int | None, predicted: int | None
) -> None:
    good = Workout(actual=3600, day=date(2026, 12, 1))
    bad = Workout(sets=every("row", 90), actual=actual, predicted=predicted, name="Day B")
    log = log_with(good, bad)
    times = {log.sessions[1].id: [LoggedSection("Main", 500)]}

    view = time_view(log, times, ALL, None)

    assert lengths(view) == [3600]
    assert (view.within, view.predicted, view.total) == (1, 1, 1)
    assert [u.workout_name for u in view.usual] == ["Day A"]
    assert (view.gaps, view.sections) == ([], [])


def test_a_workout_told_to_an_agent_is_left_out_of_everything() -> None:
    """Also when its length was said: its set times are made up."""
    good = Workout(actual=3600, day=date(2026, 12, 1))
    told = Workout(sets=every("row", 90), actual=3000, predicted=3600, name="Day B")
    log = log_with(good, told)
    log.sessions[1] = replace(log.sessions[1], times_known=False)
    times = {log.sessions[1].id: [LoggedSection("Main", 500)]}

    view = time_view(log, times, ALL, None)

    assert lengths(view) == [3600]
    assert (view.within, view.predicted, view.total) == (1, 1, 1)
    assert [u.workout_name for u in view.usual] == ["Day A"]
    assert (view.gaps, view.sections) == ([], [])


@pytest.mark.parametrize(
    ("actual", "predicted"),
    [
        (4 * 3600, None),  # not over four hours
        (4 * 3600, 3600),  # over three times the prediction, but not over four hours
        (5 * 3600, 6000),  # over four hours, but exactly three times
        (1, None),
    ],
)
def test_a_long_workout_that_may_be_real_stays(actual: int, predicted: int | None) -> None:
    assert lengths(view_of(Workout(actual=actual, predicted=predicted))) == [actual]


def test_a_workout_without_a_working_set_does_not_count() -> None:
    view = view_of(Workout(sets=()))

    assert (view.workouts, view.usual, view.total) == ([], [], 0)


def test_the_period_and_the_total_of_the_whole_history() -> None:
    view = view_of(
        Workout(actual=3000, day=date(2026, 1, 5)),
        Workout(actual=3100),
        p=period("4w", TODAY),
    )

    assert (lengths(view), view.total, view.usual[0].count) == ([3100], 2, 1)


# --- Usual --------------------------------------------------------------------------------


def test_usual_is_the_median_per_name_with_the_newest_prediction() -> None:
    log = log_with(
        Workout(actual=3000, predicted=2000, name="Day B"),
        Workout(actual=3600, predicted=3500),
        Workout(actual=3200, predicted=2500, name="Day B"),
        Workout(actual=3101, predicted=None, name="Day B"),
        Workout(actual=3000, predicted=None, name="Day C"),
        Workout(actual=3101, predicted=None, name="Day C"),  # median 3050.5 of two
    )
    ids = [session.id for session in log.sessions]

    assert time_view(log, {}, ALL, None).usual == [
        UsualLength(
            workout_name="Day B", session_id=ids[3], predicted_s=2500, actual_s=3101, count=3
        ),
        UsualLength(
            workout_name="Day C", session_id=ids[5], predicted_s=None, actual_s=3050, count=2
        ),
        UsualLength(
            workout_name="Day A", session_id=ids[1], predicted_s=3500, actual_s=3600, count=1
        ),
    ]


def test_usual_of_equal_counts_is_by_name() -> None:
    view = view_of(Workout(name="Pull"), Workout(name="Legs"))

    assert [u.workout_name for u in view.usual] == ["Legs", "Pull"]


def test_a_workout_like_another_filters_everything_but_usual_and_total() -> None:
    log = log_with(
        Workout(sets=every("squat", 100), actual=3000),
        Workout(sets=every("row", 200), actual=5000, name="Day B"),
        Workout(sets=every("row", 200), actual=5200, name="Day B"),
    )
    times = {
        log.sessions[0].id: [LoggedSection("Legs", 100)],
        log.sessions[1].id: [LoggedSection("Back", 200)],
    }

    view = time_view(log, times, ALL, log.sessions[1].id)

    assert lengths(view) == [5000, 5200]
    assert (view.within, view.predicted, view.total) == (0, 2, 3)
    assert [u.workout_name for u in view.usual] == ["Day B", "Day A"]
    assert [g.slug for g in view.gaps] == ["row"]
    assert [s.name for s in view.sections] == ["Back"]


def test_the_workout_to_be_like_may_be_outside_the_period() -> None:
    log = log_with(
        Workout(name="Day B", day=date(2026, 1, 5)),
        Workout(actual=3000),
        Workout(actual=3100, name="Day B"),
    )

    view = time_view(log, {}, period("4w", TODAY), log.sessions[0].id)

    assert lengths(view) == [3100]


def test_an_unknown_workout_keeps_usual_and_total() -> None:
    view = time_view(log_with(Workout()), {}, ALL, uuid4())

    assert (view.workouts, view.within, view.predicted) == ([], 0, 0)
    assert (len(view.usual), view.total) == (1, 1)


# --- Gaps ---------------------------------------------------------------------------------


def test_a_gap_is_the_median_between_sets_that_follow_each_other() -> None:
    sets = lift("squat", 0, 60, 160, 280, 420, 580)  # 60, 100, 120, 140, 160

    view = view_of(Workout(sets=sets))

    assert view.gaps == [SetGap(slug="squat", name="Squat", seconds=120)]


def test_a_lift_needs_five_gaps_over_all_its_workouts() -> None:
    assert view_of(Workout(sets=every("squat", 90, count=5))).gaps == []

    view = view_of(
        Workout(sets=every("squat", 90, count=4)), Workout(sets=every("squat", 100, count=3))
    )

    assert [(g.slug, g.seconds) for g in view.gaps] == [("squat", 90)]


def test_gaps_never_join_two_workouts_two_items_or_two_lifts() -> None:
    """Five pairs that look like gaps of 50 seconds, and none of them is one."""
    sets = [
        *[("squat", "a", 0, 0), ("squat", "b", 1, 50)],  # another item
        *[("row", "c", 0, 0), ("press", "c", 1, 50)],  # a swap in the middle of an item
        *[("squat", "d", 0, 0), ("squat", "d", 2, 50)],  # not the next set_index
    ]

    assert view_of(*(Workout(sets=sets) for _ in range(5))).gaps == []
    halves = (Workout(sets=[("squat", "a", i, i * 50)]) for i in range(10))
    assert view_of(*halves).gaps == []


def test_the_later_side_ends_a_one_sided_set() -> None:
    ends = [(0, 30), (100, 140), (250, 200), (320, 330), (400, 420), (500, 510)]
    sets = [("row", "row", index, end) for index, pair in enumerate(ends) for end in pair]

    view = view_of(Workout(sets=sets))

    # From 30 to 140, 250, 330, 420, 510: 110, 110, 80, 90, 90.
    assert [g.seconds for g in view.gaps] == [90]


def four_gaps_and(odd: float) -> Workout:
    """Four gaps of 100 seconds and one of `odd`: a lift has its five only if that one counts."""
    return Workout(sets=[*every("squat", 100, count=5), *lift("squat", 0, odd, item="again")])


@pytest.mark.parametrize("seconds", [0, -10, 1200.5])
def test_gaps_of_nothing_or_over_twenty_minutes_are_left_out(seconds: float) -> None:
    assert view_of(four_gaps_and(seconds)).gaps == []


def test_exactly_twenty_minutes_counts() -> None:
    assert [g.seconds for g in view_of(four_gaps_and(1200)).gaps] == [100]


def test_the_six_lifts_with_the_most_sets_of_those_with_enough_gaps() -> None:
    sets = [
        *every("many-sets-no-gaps", 0, count=30),
        *every("h", 60, count=12),
        *[s for slug in "gfedcb" for s in every(slug, 60)],
    ]

    view = view_of(Workout(sets=sets))

    assert [g.slug for g in view.gaps] == ["h", "b", "c", "d", "e", "f"]


def test_both_sides_are_one_set_when_lifts_are_ranked() -> None:
    both = [("a", "a", i, i * 60 + side) for i in range(6) for side in (0, 10)]  # 6 sets, 12 rows
    sets = [*both, *every("b", 60, count=7)]

    assert [g.slug for g in view_of(Workout(sets=sets)).gaps] == ["b", "a"]


# --- Sections -----------------------------------------------------------------------------


def test_sections_are_medians_of_the_workouts_that_have_them_most_first() -> None:
    found = sections_view(
        [("Warm-up", 300), ("Main", 1800)],
        [("Warm-up", 401), ("Main", 2000), ("Core", 400)],
        [("Main", 1900)],
    )

    assert found == [
        SectionTime(name="Main", seconds=1900),
        SectionTime(name="Core", seconds=400),
        SectionTime(name="Warm-up", seconds=350),  # 350.5 of two
    ]


def test_sections_of_one_name_in_a_workout_are_added_up() -> None:
    found = sections_view([("Main", 500), ("Main", 700), (None, 100), (None, 50)])

    assert found == [SectionTime(name="Main", seconds=1200), SectionTime(name=None, seconds=150)]


def test_equal_sections_are_by_name_and_an_empty_one_is_left_out() -> None:
    found = sections_view([("Core", 60), (None, 60), ("Arms", 60), ("Instant", 0)])

    assert [s.name for s in found] == [None, "Arms", "Core"]


def test_an_empty_account() -> None:
    assert view_of() == TimeView(
        workouts=[], within=0, predicted=0, usual=[], gaps=[], sections=[], total=0
    )


# --- The loader ---------------------------------------------------------------------------


async def times_of(http: httpx2.AsyncClient) -> dict[UUID, list[LoggedSection]]:
    user_id = UUID((await http.get("/api/v1/auth/me")).json()["id"])
    async with user_db(user_id) as db:
        return await load_section_times(db)


async def train(
    http: httpx2.AsyncClient,
    plan: dict[str, Any],
    started: datetime,
    sets: list[tuple[str | None, int, dict[str, Any]]],
    *,
    names: dict[str, str | None] | None = None,
    status: str = "finished",
) -> UUID:
    """A session whose own snapshot has these sections, with sets of (section, second, more)."""
    session = session_payload(plan, started_at=started, status=status)
    if names is not None:
        session["snapshot"] = session["snapshot"] | {
            "sections": [{"id": key, "name": name} for key, name in names.items()]
        }
    payloads = [
        set_payload(
            session["id"],
            index=n,
            started_at=started + timedelta(seconds=second),
            section_id=section,
            **extra,
        )
        for n, (section, second, extra) in enumerate(sets)
    ]
    result = await sync(http, [session], payloads)
    assert result["rejected"] == [], result
    return UUID(session["id"])


def plain(sections: list[LoggedSection]) -> list[tuple[str, float]]:
    return sorted((s.name or "", s.seconds) for s in sections)


@pytest.mark.usefixtures("seeded_library")
async def test_a_section_runs_from_its_first_start_to_its_last_end(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    session = await train(
        http,
        plan,
        MONDAY,
        [
            ("main", 0, {"kind": "warmup"}),  # it starts the section
            ("main", 100, {}),
            ("main", 900, {"deleted": True}),
            ("core", 200, {}),
            ("gone", 300, {}),  # not in the snapshot
            (None, 400, {}),  # in no section
        ],
        names={"main": "Main", "core": None},
    )

    found = await times_of(http)

    assert set(found) == {session}
    # "core" has no name and "gone" no section: two stretches without a name.
    assert plain(found[session]) == [("", 30), ("", 30), ("Main", 130)]


@pytest.mark.usefixtures("seeded_library")
async def test_names_come_from_each_workouts_own_snapshot(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    old = await train(http, plan, MONDAY, [("x", 0, {})], names={"x": "Legs"})
    new = await train(http, plan, MONDAY + timedelta(days=2), [("x", 0, {})], names={"x": "Back"})
    await train(http, plan, MONDAY + timedelta(days=3), [("x", 0, {})], status="active")

    found = await times_of(http)

    assert {key: plain(value) for key, value in found.items()} == {
        old: [("Legs", 30)],
        new: [("Back", 30)],
    }


@pytest.mark.usefixtures("seeded_library")
async def test_the_loader_holds_only_the_callers_sections_in_two_queries(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    bob = await signed_in_client("bob@example.org")
    await train(bob, await create_plan(bob, plan_document()), MONDAY, [("a-main", 0, {})])
    user_id = UUID((await ada.get("/api/v1/auth/me")).json()["id"])

    async with user_db(user_id) as db:
        with counted_queries() as statements:
            found = await load_section_times(db)

    assert (found, len(statements)) == ({}, 2)


# --- The route ----------------------------------------------------------------------------

URL = "/api/v1/progress/time"


async def read(http: httpx2.AsyncClient, **params: str) -> TimeView:
    response = await http.get(URL, params=params)
    assert response.status_code == 200, response.text
    return TimeView.model_validate(response.json())


@pytest.mark.usefixtures("seeded_library")
async def test_the_route_over_twelve_weeks_by_default(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    clock.current = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
    http = await signed_in_client("ada@example.org")
    plan = await create_plan(http, plan_document())
    sets: list[tuple[str | None, int, dict[str, Any]]] = [("a-main", 130 * n, {}) for n in range(6)]
    await train(http, plan, MONDAY - timedelta(weeks=20), sets)
    await train(http, plan, MONDAY, sets)

    view = await read(http)

    assert (len(view.workouts), view.total) == (1, 2)
    assert view.gaps == [SetGap(slug=SQUAT, name="Barbell Squat", seconds=130)]
    assert view.sections == [SectionTime(name="Main", seconds=680)]
    assert [u.workout_name for u in view.usual] == ["Day A"]
    every_one = await read(http, period="all")
    assert len(every_one.workouts) == 2
    unknown = await read(http, like=str(uuid4()))
    assert (unknown.workouts, unknown.sections, unknown.total) == ([], [], 2)
    assert unknown.usual == view.usual
    # The older workout is outside the twelve weeks and still names the same ones.
    assert await read(http, like=str(every_one.workouts[0].session_id)) == view


async def test_the_route_refuses_other_periods_and_strangers(
    signed_in_client: SignedInClient, api: httpx2.AsyncClient
) -> None:
    signed_out = await api.get(URL)
    assert (signed_out.status_code, signed_out.json()["error"]["code"]) == (401, "not_signed_in")
    http = await signed_in_client("ada@example.org")

    for params in ({"period": "month"}, {"like": "Day A"}):
        response = await http.get(URL, params=params)

        assert response.status_code == 422
        assert response.json()["error"]["code"] == "invalid_input"


@pytest.mark.usefixtures("seeded_library")
async def test_the_route_holds_only_the_callers_workouts(
    signed_in_client: SignedInClient,
) -> None:
    owner = await signed_in_client("owner@example.org")
    plan = await create_plan(owner, plan_document())
    await train(owner, plan, MONDAY, [("a-main", 0, {})])
    other = await signed_in_client("other@example.org")
    await train(other, await create_plan(other, plan_document()), MONDAY, [("a-main", 0, {})])
    theirs = (await read(owner, period="all")).workouts[0].session_id

    view = await read(other, period="all", like=str(theirs))

    # The same names on both sides, so the owner's id must not stand for one.
    assert view == await read(other, period="all", like=str(uuid4()))
    assert (view.workouts, view.sections, view.total) == ([], [], 1)
    assert [u.session_id for u in view.usual] != [theirs]
    assert (await read(owner, period="all", like=str(theirs))).total == 1
