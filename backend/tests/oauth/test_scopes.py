"""What an agent may ask for."""

import pytest

from gymtracker.oauth.clients import AgentClient
from gymtracker.oauth.scopes import OFFERED, Scope, parse_scopes


def test_rehab_exists_but_is_not_offered_yet() -> None:
    assert OFFERED == (Scope.HISTORY_READ, Scope.PLANS_WRITE, Scope.WORKOUTS_WRITE)
    assert Scope.REHAB_READ.value == "rehab:read"


@pytest.mark.parametrize(
    ("raw", "scopes"),
    [
        ("history:read", [Scope.HISTORY_READ]),
        ("workouts:write history:read", [Scope.HISTORY_READ, Scope.WORKOUTS_WRITE]),
        ("history:read history:read", [Scope.HISTORY_READ]),
        ("history:read offline_access admin rehab:read", [Scope.HISTORY_READ]),
        # Changing and logging need reading, so an agent that forgets to ask is taken to have asked.
        ("plans:write", [Scope.HISTORY_READ, Scope.PLANS_WRITE]),
        ("workouts:write offline_access", [Scope.HISTORY_READ, Scope.WORKOUTS_WRITE]),
        ("offline_access rehab:read", list(OFFERED)),  # nothing left: everything on offer
        ("", list(OFFERED)),
        (None, list(OFFERED)),
    ],
)
def test_parse_scopes(raw: str | None, scopes: list[Scope]) -> None:
    assert parse_scopes(raw) == scopes


def test_the_librarys_hook_drops_what_it_does_not_know() -> None:
    client = AgentClient(client_id="x")

    assert client.validate_scope("history:read offline_access") == ["history:read"]
    assert client.validate_scope(None) == ["history:read", "plans:write", "workouts:write"]
