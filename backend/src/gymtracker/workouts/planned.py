"""What a plan asks for: the exercises of a workout, item by item, and whether a week is a lighter
one. Pure; `prepare.py` answers with it, and `progress/held.py` works out the held lifts from it.
"""

from datetime import date

from gymtracker.plans.document import (
    ExerciseItem,
    GroupItem,
    PlanDocument,
    ProgressionRule,
    SetPrescription,
    Workout,
)


def is_deload_week(doc: PlanDocument, today: date) -> bool:
    """Week 1 starts on `started_on`; every `every_weeks`-th week is a deload week."""
    if doc.deload is None or doc.started_on is None or today < doc.started_on:
        return False
    week = (today - doc.started_on).days // 7 + 1
    return week % doc.deload.every_weeks == 0


class Planned:
    """One exercise to prepare: an exercise item, or a group member as `rounds` sets."""

    def __init__(
        self,
        item_id: str,
        group_id: str | None,
        slug: str,
        sets: list[SetPrescription],
        item: ExerciseItem | None,
    ) -> None:
        self.item_id = item_id
        self.group_id = group_id
        self.slug = slug
        self.sets = sets
        self.rule = item.progression if item else ProgressionRule()
        self.warmup = item.warmup if item else None


def planned_items(workout: Workout) -> list[Planned]:
    planned: list[Planned] = []
    for section in workout.sections:
        for item in section.items:
            if isinstance(item, ExerciseItem):
                planned.append(Planned(item.id, None, item.exercise, item.sets, item))
                continue
            assert isinstance(item, GroupItem)
            for member in item.members:
                # Each round is one set of the member; rest belongs to the round, not the set.
                rounds = [
                    SetPrescription(
                        id=f"{member.id}-{n}",
                        target=member.target,
                        weight_kg=member.weight_kg,
                        rest_s=0,
                        side=member.side,
                    )
                    for n in range(item.rounds)
                ]
                planned.append(Planned(member.id, item.id, member.exercise, rounds, None))
    return planned
