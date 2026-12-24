"""Weekly working sets per muscle, to see whether a plan covers the body evenly.

Each planned working set adds 1 to every primary muscle of its exercise and 0.5 to every
secondary muscle. Warm-ups are not in the plan's sets, so they never count (spec §9.4). A set
done on "each" side counts once, and a group member counts once per round.
"""

from collections import defaultdict
from collections.abc import Iterator, Mapping
from dataclasses import dataclass

from gymtracker.plans.document import ExerciseItem, PlanDocument

PRIMARY_WEIGHT = 1.0
SECONDARY_WEIGHT = 0.5


@dataclass(frozen=True)
class ExerciseInfo:
    """The muscles of one exercise, from the exercise library."""

    primary: list[str]
    secondary: list[str]


def muscle_shares(primary: list[str], secondary: list[str]) -> Iterator[tuple[str, float]]:
    """What one working set gives each muscle it trains. The plan editor and the Wall both
    count with this."""
    for muscle in primary:
        yield muscle, PRIMARY_WEIGHT
    for muscle in secondary:
        yield muscle, SECONDARY_WEIGHT


def weekly_sets_by_muscle(
    doc: PlanDocument, exercises: Mapping[str, ExerciseInfo]
) -> dict[str, float]:
    """Sets per muscle over every workout in the plan. Unknown exercises add nothing."""
    totals: defaultdict[str, float] = defaultdict(float)

    def add(slug: str, sets: int) -> None:
        info = exercises.get(slug)
        if info is None:
            return
        for muscle, share in muscle_shares(info.primary, info.secondary):
            totals[muscle] += sets * share

    for workout in doc.workouts:
        for section in workout.sections:
            for item in section.items:
                if isinstance(item, ExerciseItem):
                    add(item.exercise, len(item.sets))
                else:
                    for member in item.members:
                        add(member.exercise, item.rounds)
    return dict(totals)
