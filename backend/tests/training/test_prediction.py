"""Time prediction (spec §9.6): plain arithmetic on a plan, with the spec's own example."""

import json
from pathlib import Path

from gymtracker.plans.document import (
    DistanceTarget,
    ExerciseItem,
    GroupItem,
    GroupMember,
    IntervalTarget,
    Item,
    PlanDocument,
    RepsTarget,
    SetPrescription,
    Side,
    Target,
    TimeTarget,
    WarmupConfig,
    Workout,
)
from gymtracker.training.prediction import (
    ItemPrediction,
    PredictionSettings,
    correction_factor,
    predict_item,
    predict_workout,
    work_seconds,
)

SETTINGS = PredictionSettings(seconds_per_rep=3, setup_s=60)
REFERENCE = Path(__file__).parents[3] / "fixtures" / "reference-plan.json"


def exercise(
    *targets: Target,
    rest: int = 120,
    side: Side | None = None,
    spr: float | None = None,
    warmup: WarmupConfig | None = None,
) -> ExerciseItem:
    return ExerciseItem(
        id="e1",
        exercise="goblet-squat",
        sets=[
            SetPrescription(id=f"s{i}", target=t, rest_s=rest, side=side)
            for i, t in enumerate(targets)
        ],
        seconds_per_rep=spr,
        warmup=warmup or WarmupConfig(),
    )


def predict(item: Item, warmup_count: int = 0) -> ItemPrediction:
    return predict_item(item, spr_default=3, setup_s=60, warmup_count=warmup_count)


def test_spec_example() -> None:
    result = predict(exercise(*[RepsTarget(min=8, max=10)] * 3))
    assert result.total_s == 390  # about 6.5 minutes
    assert result.work_s == 90  # setup and rest are not work


def test_each_side_doubles_work_not_rest() -> None:
    result = predict(exercise(*[RepsTarget(min=10, max=10)] * 2, rest=60, side="each"))
    assert result.total_s == 2 * 60 + 60 + 60


def test_warmup_adds_time() -> None:
    result = predict(exercise(*[RepsTarget(min=8, max=10)] * 3), warmup_count=1)
    assert result.total_s == 390 + 90  # 10 reps x 3 s + 60 s rest


def test_exercise_own_seconds_per_rep_wins() -> None:
    result = predict(exercise(RepsTarget(min=10, max=10), spr=5))
    assert result.work_s == 50


def test_group_rounds() -> None:
    group = GroupItem(
        id="g1",
        kind="superset",
        rounds=3,
        rest_after_round_s=90,
        members=[
            GroupMember(id="m1", exercise="a", target=RepsTarget(min=10, max=10)),
            GroupMember(id="m2", exercise="b", target=TimeTarget(min_s=30, max_s=30)),
        ],
    )
    result = predict(group)
    assert result.total_s == 3 * (30 + 30) + 2 * 90 + 60
    assert result.work_s == 180


def test_distance_and_intervals() -> None:
    distance = predict(exercise(*[DistanceTarget(meters=250)] * 4, rest=60))
    assert distance.total_s == 4 * 71 + 3 * 60 + 60
    intervals = predict(exercise(IntervalTarget(rounds=6, work_s=20, easy_s=40)))
    assert intervals.total_s == 360 + 60


def test_work_seconds_per_target_kind() -> None:
    assert work_seconds(RepsTarget(min=6, max=8), 3) == 24
    assert work_seconds(TimeTarget(min_s=30, max_s=40), 3) == 40
    assert work_seconds(DistanceTarget(meters=500, estimated_s=120), 3) == 120


def test_correction_needs_three_sessions() -> None:
    assert correction_factor([1.2, 1.3]) is None
    assert correction_factor([1.2, 1.3, 1.1]) == 1.2
    assert correction_factor([5, 5, 5]) == 2.0
    assert correction_factor([0.1, 0.1, 0.1]) == 0.5


def test_correction_uses_only_the_last_ten() -> None:
    assert correction_factor([2.0] * 5 + [1.0] * 10) == 1.0


def test_correction_scales_everything_but_setup() -> None:
    item = exercise(*[RepsTarget(min=8, max=10)] * 3)
    workout = Workout(id="w", name="W", sections=[{"id": "sec", "items": [item]}])
    plain = predict_workout(workout, settings=SETTINGS, warmup_counts={}, corrections={})
    scaled = predict_workout(
        workout, settings=SETTINGS, warmup_counts={}, corrections={"goblet-squat": 2.0}
    )
    assert plain.total_s == 390
    # Work 90 s + rest 240 s doubled; the 60 s setup stays: 60 + 2 x 330.
    assert scaled.total_s == 60 + 2 * 330
    assert scaled.by_item == {"e1": 720}
    assert scaled.by_section == {"sec": 720}


def test_correction_includes_warmups_and_rest() -> None:
    """A user who takes 20% longer, rests included, gets 20% more for the measured stretch."""
    item = exercise(*[RepsTarget(min=8, max=10)] * 3, warmup=WarmupConfig(enabled=True))
    workout = Workout(id="w", name="W", sections=[{"id": "sec", "items": [item]}])
    scaled = predict_workout(
        workout, settings=SETTINGS, warmup_counts={"e1": 1}, corrections={"goblet-squat": 1.2}
    )
    stretch = 90 + 240 + (30 + 60)  # work, rest between sets, one warm-up set
    assert scaled.total_s == 60 + stretch + round(stretch * 0.2)


def test_reference_plan_predicts_every_workout() -> None:
    doc = PlanDocument.model_validate(json.loads(REFERENCE.read_text("utf-8")))
    assert len(doc.workouts) == 3
    for workout in doc.workouts:
        counts = {
            item.id: len(item.warmup.sets) if item.warmup.enabled else 0
            for section in workout.sections
            for item in section.items
            if isinstance(item, ExerciseItem)
        }
        result = predict_workout(workout, settings=SETTINGS, warmup_counts=counts, corrections={})
        assert result.total_s > 0
        assert result.total_s == sum(result.by_section.values())
