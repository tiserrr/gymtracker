"""Which plate Today shows, and which are nearly yours (spec §3).

A pure function of the lifts' next plates: nothing here reads the database. The phone needs the
same choice without signal; its cases are in `fixtures/today-cases.json`.
"""

from collections.abc import Collection, Sequence
from decimal import Decimal

from pydantic import BaseModel

from gymtracker.progress.plates import Family, Goal, milestone_goal

NEARLY_FROM = 0.5  # "at least half way"
NEARLY_AT_MOST = 3


class LiftGoal(BaseModel):
    """The next plate of a lift, or of the workouts done (no `slug`). In the user's unit."""

    slug: str | None
    name: str | None  # None for workouts, and for a lift whose library row is gone
    family: Family
    next: Decimal
    now: Decimal
    to_go: Decimal
    fraction: float

    @classmethod
    def of(cls, goal: Goal, slug: str | None = None, name: str | None = None) -> "LiftGoal":
        return cls(
            slug=slug,
            name=name,
            family=goal.family,
            next=goal.next,
            now=goal.now,
            to_go=goal.to_go,
            fraction=goal.fraction,
        )


def choose_goals(
    lifts: Sequence[LiftGoal], today: Collection[str], held: Collection[str], workouts: int
) -> tuple[LiftGoal, list[LiftGoal]]:
    """The goal and the "nearly yours" list.

    `lifts` are the weight goals of the user's lifts, `today` the slugs of today's workout in its
    order, `held` the slugs whose weight is not to go up today, `workouts` those finished with a
    working set. The goal is today's lift closest to its plate (the earlier one wins a tie),
    else the next workouts plate. A held lift is neither the goal nor nearly; a lift appears
    once. Nearly is highest fraction first; a tie keeps the order of `lifts` (the board gives
    them in the order first logged), also when it decides which lift is left out of the three.
    """
    open_lifts = {lift.slug: lift for lift in lifts if lift.slug not in held}
    todays = [open_lifts[slug] for slug in today if slug in open_lifts]
    goal = max(todays, key=lambda lift: lift.fraction, default=None)
    if goal is None:
        goal = LiftGoal.of(milestone_goal("workouts", Decimal(workouts)))
    nearly = [
        lift
        for slug, lift in open_lifts.items()
        if slug != goal.slug and lift.fraction >= NEARLY_FROM
    ]
    nearly.sort(key=lambda lift: lift.fraction, reverse=True)
    return goal, nearly[:NEARLY_AT_MOST]
