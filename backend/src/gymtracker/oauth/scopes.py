"""What an agent may be allowed to do. The person can only narrow what the agent asks for."""

from enum import StrEnum


class Scope(StrEnum):
    HISTORY_READ = "history:read"
    PLANS_WRITE = "plans:write"
    WORKOUTS_WRITE = "workouts:write"
    REHAB_READ = "rehab:read"


# Rehab is left out until stage 3 gives it something to read.
OFFERED: tuple[Scope, ...] = (Scope.HISTORY_READ, Scope.PLANS_WRITE, Scope.WORKOUTS_WRITE)


def parse_scopes(raw: str | None) -> list[Scope]:
    """The offered scopes named in `raw`, in our order.

    Anything else is dropped, not refused: agents ask for scopes of their own, such as
    `offline_access`. If nothing is left, everything on offer: the person decides anyway.
    """
    asked = set((raw or "").split())
    return [scope for scope in OFFERED if scope in asked] or list(OFFERED)
