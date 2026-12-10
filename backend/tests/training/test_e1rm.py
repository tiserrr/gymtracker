from decimal import Decimal as D

from gymtracker.training.e1rm import epley


def test_epley() -> None:
    assert epley(D("100"), 5) == D("116.7")


def test_single_rep_is_the_weight() -> None:
    assert epley(D("100"), 1) == D("100")


def test_no_estimate_without_weight_or_reps() -> None:
    assert epley(D("0"), 5) is None
    assert epley(D("50"), 0) is None
    assert epley(D("-1"), 5) is None
