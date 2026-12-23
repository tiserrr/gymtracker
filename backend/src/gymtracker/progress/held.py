"""Held lifts (spec §5.3): those whose weight the app does not raise, because of pain or a
lighter week. They have no goal plate and no "to go", on Today and in Progress alike.

A pure function of the followed plan, the working sets and the day: nothing is stored.
"""

from collections.abc import Sequence
from datetime import date
from typing import Literal

from gymtracker.plans.document import PlanDocument
from gymtracker.progress.bests import LoggedFact
from gymtracker.progress.facts import highest_pain, last_sets_of, logged_by_lift
from gymtracker.training.progression import pain_holds
from gymtracker.workouts.prepare import is_deload_week, planned_items

Held = Literal["pain", "deload"]


def held_lifts(
    doc: PlanDocument | None, facts: Sequence[LoggedFact], today: date
) -> dict[str, Held]:
    """By slug, among the lifts with sets in `facts`; `doc` is the plan, None without one.

    In a lighter week every lift is held. Otherwise a lift is held when some item of the plan,
    in any workout, would be given last time's weights again for pain.
    """
    if doc is None:
        return {}
    history = logged_by_lift(facts)
    if is_deload_week(doc, today):
        return dict.fromkeys(history, "deload")
    held: dict[str, Held] = {}
    for workout in doc.workouts:
        for item in planned_items(workout):
            last = last_sets_of(history.get(item.slug, []))
            if pain_holds(item.rule, highest_pain(logged.pain for logged in last)):
                held[item.slug] = "pain"
    return held
