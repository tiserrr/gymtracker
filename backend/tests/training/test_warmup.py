from decimal import Decimal as D

from gymtracker.plans.document import WarmupConfig, WarmupStep
from gymtracker.training.warmup import WarmupSet, compute_warmups

STEP = D("2.5")
ONE = WarmupConfig(enabled=True)
TWO = WarmupConfig(
    enabled=True, sets=[WarmupStep(percent=40, reps=10), WarmupStep(percent=80, reps=6)]
)


def test_default_warmup_is_forty_percent_by_ten() -> None:
    result = compute_warmups(ONE, working_kg=D("60"), first_working_kg=None, step=STEP)
    assert result == [WarmupSet(D("25.0"), 10)]


def test_heavier_warmup_added() -> None:
    result = compute_warmups(TWO, working_kg=D("60"), first_working_kg=None, step=STEP)
    assert result == [WarmupSet(D("25.0"), 10), WarmupSet(D("47.5"), 6)]


def test_never_heavier_than_first_working_set() -> None:
    result = compute_warmups(ONE, working_kg=D("60"), first_working_kg=D("20"), step=STEP)
    assert result == [WarmupSet(D("17.5"), 10)]


def test_set_that_caps_to_zero_or_less_is_dropped() -> None:
    result = compute_warmups(ONE, working_kg=D("60"), first_working_kg=D("2.5"), step=STEP)
    assert result == []


def test_disabled_gives_nothing() -> None:
    cfg = WarmupConfig(enabled=False)
    assert compute_warmups(cfg, working_kg=D("60"), first_working_kg=None, step=STEP) == []


def test_no_working_weight_yet_keeps_the_reps_without_a_weight() -> None:
    # First time on a lift with no starting weight: the warm-up is still done, the user types
    # its weight (spec §9.4).
    result = compute_warmups(TWO, working_kg=None, first_working_kg=None, step=STEP)
    assert result == [WarmupSet(None, 10), WarmupSet(None, 6)]


def test_unweighted_gives_nothing() -> None:
    assert compute_warmups(ONE, working_kg=D("0"), first_working_kg=None, step=STEP) == []
    assert compute_warmups(ONE, working_kg=D("-5"), first_working_kg=None, step=STEP) == []


def test_pound_user_warmups_land_on_pound_steps() -> None:
    # 40% of 135 lb (61.235 kg) is 54 lb -> 55 lb; 80% is 108 lb -> 110 lb.
    result = compute_warmups(
        TWO, working_kg=D("61.235"), first_working_kg=None, step=STEP, units="lb"
    )
    assert result == [WarmupSet(D("24.948"), 10), WarmupSet(D("49.895"), 6)]


def test_pound_user_cap_is_one_pound_step_below() -> None:
    # 40% of 135 lb rounds to 55 lb, which is not below a 45 lb (20.412 kg) first set: 40 lb.
    result = compute_warmups(
        ONE, working_kg=D("61.235"), first_working_kg=D("20.412"), step=STEP, units="lb"
    )
    assert result == [WarmupSet(D("18.144"), 10)]
