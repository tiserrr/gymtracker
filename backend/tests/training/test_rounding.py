from decimal import Decimal as D

from gymtracker.training.progression import default_increment
from gymtracker.training.rounding import increment_for, round_to_increment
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
