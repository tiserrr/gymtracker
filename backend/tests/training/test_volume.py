"""Weekly working sets per muscle: primary +1, secondary +0.5, warm-ups never count."""

from gymtracker.plans.document import (
    ExerciseItem,
    GroupItem,
    GroupMember,
    PlanDocument,
    RepsTarget,
    SetPrescription,
    WarmupConfig,
)
from gymtracker.training.volume import ExerciseInfo, weekly_sets_by_muscle

INFO = {
    "bench": ExerciseInfo(primary=["chest"], secondary=["triceps", "shoulders"]),
    "row": ExerciseInfo(primary=["lats"], secondary=["biceps"]),
    "curl": ExerciseInfo(primary=["biceps"], secondary=[]),
}


def sets(n: int, side=None, *, prefix: str = "s") -> list[SetPrescription]:  # type: ignore[no-untyped-def]
    return [
        SetPrescription(id=f"{prefix}{i}", target=RepsTarget(min=8, max=10), side=side)
        for i in range(n)
    ]


def plan(*items) -> PlanDocument:  # type: ignore[no-untyped-def]
    return PlanDocument.model_validate(
        {
            "name": "P",
            "schedule": "rotation",
            "workouts": [{"id": "w", "name": "W", "sections": [{"id": "s", "items": list(items)}]}],
        }
    )


def test_primary_and_secondary_counting() -> None:
    bench = ExerciseItem(id="i1", exercise="bench", sets=sets(3))
    row = ExerciseItem(id="i2", exercise="row", sets=sets(2, prefix="r"))
    curl = ExerciseItem(id="i3", exercise="curl", sets=sets(2, prefix="c"))
    result = weekly_sets_by_muscle(plan(bench, row, curl), INFO)
    assert result == {
        "chest": 3,
        "triceps": 1.5,
        "shoulders": 1.5,
        "lats": 2,
        "biceps": 2 + 1,  # curls (primary) plus rows (secondary)
    }


def test_warmups_excluded() -> None:
    warm = WarmupConfig(enabled=True)
    bench = ExerciseItem(id="i1", exercise="bench", sets=sets(3), warmup=warm)
    assert weekly_sets_by_muscle(plan(bench), INFO)["chest"] == 3


def test_each_side_counts_once() -> None:
    bench = ExerciseItem(id="i1", exercise="bench", sets=sets(3, side="each"))
    assert weekly_sets_by_muscle(plan(bench), INFO)["chest"] == 3


def test_group_members_count_rounds() -> None:
    group = GroupItem(
        id="g",
        kind="superset",
        rounds=3,
        rest_after_round_s=60,
        members=[
            GroupMember(id="m1", exercise="bench", target=RepsTarget(min=8, max=8)),
            GroupMember(id="m2", exercise="row", target=RepsTarget(min=8, max=8)),
        ],
    )
    result = weekly_sets_by_muscle(plan(group), INFO)
    assert result["chest"] == 3 and result["lats"] == 3


def test_unknown_exercise_contributes_nothing() -> None:
    ghost = ExerciseItem(id="i1", exercise="not-in-library", sets=sets(3))
    assert weekly_sets_by_muscle(plan(ghost), INFO) == {}
