from decimal import Decimal as D

from gymtracker.plans.document import (
    DistanceTarget,
    IntervalTarget,
    ProgressionRule,
    RepsTarget,
    SetPrescription,
    TimeTarget,
)
from gymtracker.training.progression import LastSet, SetSuggestion, suggest

STEP = D("2.5")
RULE = ProgressionRule()


def planned(n: int = 3, weight: str | None = None) -> list[SetPrescription]:
    return [
        SetPrescription(
            id=f"s{i}",
            target=RepsTarget(min=8, max=10),
            weight_kg=D(weight) if weight else None,
        )
        for i in range(n)
    ]


def last(*pairs: tuple[str | None, int | None]) -> list[LastSet]:
    return [LastSet(kg=D(kg) if kg else None, reps=reps, side=None) for kg, reps in pairs]


def run(rule: ProgressionRule, sets, history, *, pain=None, deload=False):  # type: ignore[no-untyped-def]
    return suggest(rule, sets, history, last_max_pain=pain, step=STEP, deload_week=deload)


def test_all_sets_at_top_of_range_adds_weight() -> None:
    result = run(RULE, planned(), last(("50", 10), ("55", 10), ("57.5", 10)))
    assert result.reason == "increase"
    assert [s.kg for s in result.sets] == [D("52.5"), D("57.5"), D("60")]
    assert [s.reps for s in result.sets] == [8, 8, 8]


def test_rule_increment_overrides_default_step() -> None:
    rule = ProgressionRule(increment_kg=D("1.25"))
    result = run(rule, planned(1), last(("50", 10)))
    assert result.sets == [SetSuggestion(kg=D("51.25"), reps=8)]


def test_otherwise_same_weight_one_more_rep() -> None:
    result = run(RULE, planned(), last(("50", 10), ("55", 9), ("57.5", 8)))
    assert result.reason == "same_more_reps"
    assert [s.kg for s in result.sets] == [D("50"), D("55"), D("57.5")]
    assert [s.reps for s in result.sets] == [10, 10, 9]


def test_pain_at_threshold_holds_weight() -> None:
    result = run(RULE, planned(), last(("50", 10), ("55", 10), ("57.5", 10)), pain=4)
    assert result.reason == "hold_pain"
    assert [s.kg for s in result.sets] == [D("50"), D("55"), D("57.5")]


def test_pain_below_threshold_is_not_held() -> None:
    result = run(RULE, planned(), last(("50", 10), ("55", 10), ("57.5", 10)), pain=3)
    assert result.reason == "increase"


def test_no_history_uses_plan_or_nothing() -> None:
    with_weight = run(RULE, planned(2, "40"), None)
    assert with_weight.reason == "no_history"
    assert with_weight.sets == [SetSuggestion(D("40"), 8), SetSuggestion(D("40"), 8)]
    without = run(RULE, planned(2), [])
    assert without.reason == "no_history"
    assert without.sets == [SetSuggestion(None, 8), SetSuggestion(None, 8)]


def test_no_history_for_time_target_has_no_reps() -> None:
    sets = [SetPrescription(id="t", target=TimeTarget(min_s=30, max_s=40))]
    assert run(RULE, sets, None).sets == [SetSuggestion(None, None)]


def test_deload_halves_sets_rounding_up_and_keeps_weights() -> None:
    result = run(RULE, planned(3), last(("50", 10), ("55", 10), ("57.5", 10)), deload=True)
    assert result.reason == "deload"
    assert [s.kg for s in result.sets] == [D("50"), D("55")]


def test_deload_keeps_at_least_one_set() -> None:
    result = run(RULE, planned(1), last(("50", 10)), deload=True)
    assert len(result.sets) == 1


def test_deload_beats_pain() -> None:
    result = run(RULE, planned(2), last(("50", 10), ("50", 10)), pain=8, deload=True)
    assert result.reason == "deload"


def test_rule_none_repeats_last_values() -> None:
    result = run(ProgressionRule(kind="none"), planned(2), last(("50", 10), ("50", 7)))
    assert result.reason == "manual"
    assert result.sets == [SetSuggestion(D("50"), 10), SetSuggestion(D("50"), 7)]


def test_extra_planned_sets_copy_last_suggested_set() -> None:
    result = run(RULE, planned(3), last(("50", 8), ("55", 8)))
    assert [s.kg for s in result.sets] == [D("50"), D("55"), D("55")]
    assert [s.reps for s in result.sets] == [9, 9, 9]


def test_fewer_planned_sets_than_last_time() -> None:
    result = run(RULE, planned(1), last(("50", 8), ("55", 8)))
    assert [s.kg for s in result.sets] == [D("50")]


def test_bodyweight_never_gets_a_weight_increase() -> None:
    result = run(RULE, planned(2), last((None, 10), ("0", 10)))
    assert result.reason == "same_more_reps"
    assert [s.kg for s in result.sets] == [None, D("0")]
    assert [s.reps for s in result.sets] == [10, 10]


def test_missing_last_reps_starts_at_range_minimum() -> None:
    result = run(RULE, planned(1), last(("50", None)))
    assert result.sets == [SetSuggestion(D("50"), 8)]


def test_empty_plan_with_history_does_not_crash() -> None:
    result = run(RULE, [], last(("50", 10)))
    assert result.reason == "manual"
    assert result.sets == [SetSuggestion(D("50"), 10)]


def test_time_target_repeats_last_values() -> None:
    sets = [SetPrescription(id="t", target=TimeTarget(min_s=30, max_s=40))]
    result = run(RULE, sets, [LastSet(kg=None, reps=None, side=None)])
    assert result.reason == "manual"
    assert result.sets == [SetSuggestion(None, None)]


def test_distance_and_interval_targets_repeat_last_values() -> None:
    for target in (DistanceTarget(meters=250), IntervalTarget(rounds=6, work_s=20, easy_s=40)):
        sets = [SetPrescription(id="x", target=target, weight_kg=D("10"))]
        result = run(RULE, sets, last(("10", None)))
        assert result.reason == "manual"
        assert result.sets == [SetSuggestion(D("10"), None)]


def test_deload_uses_the_plans_set_factor() -> None:
    result = suggest(
        RULE,
        planned(3),
        last(("50", 10), ("55", 10), ("57.5", 10)),
        last_max_pain=None,
        step=STEP,
        deload_week=True,
        set_factor=0.4,
    )
    assert len(result.sets) == 2  # ceil(3 x 0.4)


def test_extra_set_done_last_time_does_not_block_progress() -> None:
    # Plan now has 2 sets; the third set last time fell short but is no longer planned.
    result = run(RULE, planned(2), last(("50", 10), ("50", 10), ("50", 6)))
    assert result.reason == "increase"
    assert [s.kg for s in result.sets] == [D("52.5"), D("52.5")]


def test_increase_leaves_unweighted_sets_unweighted() -> None:
    result = run(RULE, planned(2), last(("50", 10), ("0", 10)))
    assert result.reason == "increase"
    assert [s.kg for s in result.sets] == [D("52.5"), D("0")]
