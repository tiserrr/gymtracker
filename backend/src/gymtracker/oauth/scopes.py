"""What an agent may be allowed to do. The person can only narrow what the agent asks for."""

from collections.abc import Collection
from enum import StrEnum


class Scope(StrEnum):
    HISTORY_READ = "history:read"
    PLANS_WRITE = "plans:write"
    WORKOUTS_WRITE = "workouts:write"
    REHAB_READ = "rehab:read"


# Rehab is left out until stage 3 gives it something to read.
OFFERED: tuple[Scope, ...] = (Scope.HISTORY_READ, Scope.PLANS_WRITE, Scope.WORKOUTS_WRITE)
# An agent has to read a plan before it can change it, and the exercises before it can log one.
NEED_READING = frozenset({Scope.PLANS_WRITE, Scope.WORKOUTS_WRITE})


def lacks_reading(scopes: Collection[str]) -> bool:
    """Changing or logging, without the reading they need: nobody may grant that."""
    return Scope.HISTORY_READ not in scopes and not NEED_READING.isdisjoint(scopes)


def parse_scopes(raw: str | None) -> list[Scope]:
    """The offered scopes named in `raw`, in our order.

    Anything else is dropped, not refused: agents ask for scopes of their own, such as
    `offline_access`. If nothing is left, everything on offer: the person decides anyway. One that
    asks to change or log without reading is taken to ask for that too, or nobody could let it in.
    """
    asked = set((raw or "").split())
    if lacks_reading(asked):
        asked.add(Scope.HISTORY_READ)
    return [scope for scope in OFFERED if scope in asked] or list(OFFERED)
