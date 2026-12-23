"""Estimated one-rep max with the Epley formula: weight x (1 + reps / 30).

One rep is the weight itself. With no weight or no reps there is nothing to estimate, so the
answer is None (bodyweight and timed sets have no estimate).
"""

from decimal import ROUND_HALF_UP, Decimal


def epley(kg: Decimal, reps: int) -> Decimal | None:
    if reps < 1 or kg <= 0:
        return None
    if reps == 1:
        return kg
    # Divide last: reps / 30 does not end, so an exact half would come out just under it.
    return (kg * (30 + reps) / 30).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
