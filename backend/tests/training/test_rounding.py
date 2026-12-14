from decimal import Decimal as D

from gymtracker.training.progression import default_increment
from gymtracker.training.rounding import (
    increment_for,
    one_step_below,
    pound_step,
    round_for_user,
    round_to_increment,
)
from gymtracker.users.settings_routes import Increments

INC = Increments(barbell=2.5, dumbbell=2, machine=5, cable=2.5, kettlebell=4, other=1)


def test_rounds_to_nearest_step() -> None:
    assert round_to_increment(D("23.9"), D("2.5")) == D("25.0")
    assert round_to_increment(D("22.4"), D("2.5")) == D("22.5")


def test_halves_round_up() -> None:
    assert round_to_increment(D("1.25"), D("2.5")) == D("2.5")
    assert round_to_increment(D("3.75"), D("2.5")) == D("5.0")


def test_zero_step_leaves_weight_alone() -> None:
    assert round_to_increment(D("23.9"), D("0")) == D("23.9")


def test_equipment_maps_to_increment_field() -> None:
    assert increment_for("barbell", INC) == D("2.5")
    assert increment_for("e-z curl bar", INC) == D("2.5")
    assert increment_for("dumbbell", INC) == D("2")
    assert increment_for("machine", INC) == D("5")
    assert increment_for("cable", INC) == D("2.5")
    assert increment_for("kettlebells", INC) == D("4")
    assert increment_for("kettlebell", INC) == D("4")


def test_unknown_equipment_uses_other() -> None:
    for name in ("body only", "bands", "other", "none", "", "Foam Roll"):
        assert increment_for(name, INC) == D("1")


def test_default_increments() -> None:
    assert default_increment("lower", "barbell") == D("5")
    assert default_increment("lower", "machine") == D("5")
    assert default_increment("upper", "barbell") == D("2.5")
    assert default_increment("upper", "cable") == D("2.5")
    assert default_increment("upper", "machine") == D("2.5")
    assert default_increment("lower", "dumbbell") == D("2")
    assert default_increment("upper", "dumbbell") == D("2")
    assert default_increment("lower", "cable") == D("2.5")
    assert default_increment("upper", "kettlebell") == D("4")
    assert default_increment("full", "barbell") == D("2.5")
    assert default_increment("core", "body only") == D("1")


def test_pound_step_follows_the_phone_stepper() -> None:
    assert pound_step(D("2.5")) == D(5)
    assert pound_step(D("5")) == D(5)
    assert pound_step(D("2")) == D("2.5")
    assert pound_step(D("1")) == D("2.5")


def test_pound_users_round_in_pounds() -> None:
    # 61.235 kg + 2.5 kg = 140.5 lb -> 140 lb = 63.503 kg.
    assert round_for_user(D("63.735"), D("2.5"), "lb") == D("63.503")
    # 135 lb already on the 5 lb step stays 135 lb.
    assert round_for_user(D("61.235"), D("2.5"), "lb") == D("61.235")
    # Small steps: 2.5 lb. 21 kg = 46.3 lb -> 47.5 lb = 21.546 kg.
    assert round_for_user(D("21"), D("2"), "lb") == D("21.546")


def test_kilogram_users_round_as_before() -> None:
    assert round_for_user(D("23.9"), D("2.5"), "kg") == round_to_increment(D("23.9"), D("2.5"))


def test_one_step_below_in_each_unit() -> None:
    assert one_step_below(D("60"), D("2.5"), "kg") == D("57.5")
    # 135 lb - 5 lb = 130 lb = 58.967 kg.
    assert one_step_below(D("61.235"), D("2.5"), "lb") == D("58.967")
