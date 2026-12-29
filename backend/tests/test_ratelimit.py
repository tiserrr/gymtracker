"""The in-memory rate limiter and the client-IP rule."""

import ast
import asyncio
from dataclasses import dataclass, field, fields
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from starlette.requests import Request

import gymtracker
from conftest import FakeClock, SignedInClient
from gymtracker.clientip import client_ip
from gymtracker.config import Settings
from gymtracker.demo.service import MAINTENANCE_INTERVAL_S, MAINTENANCE_TIMEOUT_S
from gymtracker.main import create_app
from gymtracker.ratelimit import FIFTEEN_MINUTES, ONE_MINUTE, RateLimiter, RateLimits

START = "/api/v1/auth/email/start"


class FakeTime:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_allows_up_to_the_limit_then_blocks() -> None:
    limiter = RateLimiter(3, 60, clock=FakeTime())

    assert [limiter.hit("a") for _ in range(5)] == [True, True, True, False, False]


def test_keys_are_independent() -> None:
    limiter = RateLimiter(1, 60, clock=FakeTime())

    assert limiter.hit("a") is True
    assert limiter.hit("b") is True
    assert limiter.hit("a") is False


def test_window_slides() -> None:
    time = FakeTime()
    limiter = RateLimiter(2, 60, clock=time)
    limiter.hit("a")
    time.now += 30
    limiter.hit("a")
    assert limiter.hit("a") is False

    time.now += 30.5  # the first hit is now 60.5 s old; the second is 30.5 s old
    assert limiter.hit("a") is True
    assert limiter.hit("a") is False


def test_blocked_hits_do_not_extend_the_block() -> None:
    time = FakeTime()
    limiter = RateLimiter(1, 60, clock=time)
    limiter.hit("a")
    time.now += 59
    assert limiter.hit("a") is False

    time.now += 1.5

    assert limiter.hit("a") is True


def test_retry_after_counts_down_to_the_oldest_hit_leaving() -> None:
    time = FakeTime()
    limiter = RateLimiter(1, 60, clock=time)
    limiter.hit("a")
    time.now += 20

    assert limiter.retry_after("a") == 40


def test_idle_keys_are_forgotten() -> None:
    time = FakeTime()
    limiter = RateLimiter(1, 60, clock=time)
    for n in range(50):
        limiter.hit(f"key{n}")
    time.now += 61

    limiter.sweep()

    assert limiter.tracked_keys() == 0


def test_many_live_keys_do_not_cost_a_full_sweep_per_hit() -> None:
    """Above the threshold a sweep only runs again once the table has doubled, so a flood of
    keys that are all still live costs a few scans, not one per request."""
    limiter = RateLimiter(1, 60, clock=FakeTime(), sweep_threshold=10)
    sweeps = 0
    real_sweep = limiter.sweep

    def counted_sweep() -> None:
        nonlocal sweeps
        sweeps += 1
        real_sweep()

    limiter.sweep = counted_sweep  # type: ignore[method-assign]

    for n in range(1000):
        limiter.hit(f"key{n}")

    assert limiter.tracked_keys() == 1000  # all still inside the window: nothing to forget
    assert sweeps <= 8  # 10 -> 20 -> 40 ... -> 1280


def test_sweeping_resumes_once_keys_go_quiet() -> None:
    time = FakeTime()
    limiter = RateLimiter(1, 60, clock=time, sweep_threshold=10)
    for n in range(100):
        limiter.hit(f"old{n}")
    time.now += 61

    for n in range(300):
        limiter.hit(f"new{n}")

    assert limiter.tracked_keys() == 300  # the old keys were dropped along the way


def make_request(app: FastAPI, peer: str, real_ip: str | None) -> Request:
    headers = [(b"x-real-ip", real_ip.encode())] if real_ip else []
    return Request({"type": "http", "app": app, "client": (peer, 40000), "headers": headers})


def test_forwarded_ip_ignored_from_untrusted_peer(app: FastAPI) -> None:
    request = make_request(app, "10.9.9.9", "1.2.3.4")

    assert client_ip(request) == "10.9.9.9"


def test_forwarded_ip_used_from_trusted_proxy(app: FastAPI) -> None:
    request = make_request(app, "172.30.77.5", "1.2.3.4")

    assert client_ip(request) == "1.2.3.4"


def test_trusted_proxy_without_header_uses_the_peer(app: FastAPI) -> None:
    assert client_ip(make_request(app, "172.30.77.5", None)) == "172.30.77.5"


def test_garbage_forwarded_ip_is_ignored(app: FastAPI) -> None:
    assert client_ip(make_request(app, "172.30.77.5", "not-an-ip")) == "172.30.77.5"


def test_missing_peer_is_unknown(app: FastAPI) -> None:
    request = Request({"type": "http", "app": app, "client": None, "headers": []})

    assert client_ip(request) == "unknown"


async def test_email_start_limited_per_ip(app: FastAPI) -> None:
    # 20 per 15 minutes per IP, across different addresses.
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        for n in range(20):
            assert (await http.post(START, json={"email": f"u{n}@example.org"})).status_code == 202
        blocked = await http.post(START, json={"email": "u99@example.org"})

    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "rate_limited"


async def test_limit_follows_the_real_ip_behind_the_trusted_proxy(app: FastAPI) -> None:
    transport = httpx2.ASGITransport(app=app, client=("172.30.77.2", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        for n in range(20):
            await http.post(
                START, json={"email": f"u{n}@example.org"}, headers={"X-Real-IP": "198.51.100.1"}
            )
        same_ip = await http.post(
            START, json={"email": "x@example.org"}, headers={"X-Real-IP": "198.51.100.1"}
        )
        other_ip = await http.post(
            START, json={"email": "y@example.org"}, headers={"X-Real-IP": "198.51.100.2"}
        )

    assert same_ip.status_code == 429
    assert other_ip.status_code == 202


async def test_a_refusal_by_one_limit_is_not_counted_by_the_other(app: FastAPI) -> None:
    """Retrying one address that hit its own limit must not use up the whole address's budget
    for everyone else behind the same IP."""
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        for _ in range(5):
            assert (await http.post(START, json={"email": "ada@example.org"})).status_code == 202
        for _ in range(5):  # over the per-address limit of 5
            assert (await http.post(START, json={"email": "ada@example.org"})).status_code == 429
        others = [
            (await http.post(START, json={"email": f"u{n}@example.org"})).status_code
            for n in range(16)
        ]

    # 5 sent + 15 = the per-IP limit of 20; the refused retries were not counted.
    assert others == [202] * 15 + [429]


async def test_verify_limited_per_ip(api: httpx2.AsyncClient) -> None:
    codes = [
        (await api.post("/api/v1/auth/email/verify", json={"token": f"t{n}"})).status_code
        for n in range(21)
    ]

    assert codes == [400] * 20 + [429]


async def test_the_per_ip_email_limit_is_a_setting(settings: Settings, clock: FakeClock) -> None:
    app = create_app(
        settings.model_copy(update={"email_per_ip_limit": 22}),
        now=clock,
        maintenance_interval_s=None,
    )
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        codes = [
            (await http.post(START, json={"email": f"u{n}@example.org"})).status_code
            for n in range(23)
        ]

    assert codes == [202] * 22 + [429]


async def test_the_per_ip_demo_limit_is_a_setting(settings: Settings, clock: FakeClock) -> None:
    app = create_app(
        settings.model_copy(update={"demo_per_ip_limit": 1}),
        now=clock,
        maintenance_interval_s=None,
    )
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        codes = [(await http.post("/api/v1/demo")).status_code for _ in range(2)]

    assert codes == [200, 429]
    assert Settings.model_fields["demo_per_ip_limit"].default == 5


async def test_the_per_ip_limit_on_registering_agents_is_a_setting(
    settings: Settings, clock: FakeClock
) -> None:
    app = create_app(
        settings.model_copy(update={"agents_enabled": True, "register_agent_per_ip_limit": 1}),
        now=clock,
        maintenance_interval_s=None,
    )
    agent = {"client_name": "Training helper", "redirect_uris": ["http://localhost/callback"]}
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 1))
    async with httpx2.AsyncClient(transport=transport, base_url="https://testserver") as http:
        codes = [
            (await http.post("/api/v1/oauth/register", json=agent)).status_code for _ in range(2)
        ]

    assert codes == [201, 429]
    assert Settings.model_fields["register_agent_per_ip_limit"].default == 10


ME = "/api/v1/auth/me"


async def test_signed_in_routes_are_limited_per_user(
    app: FastAPI, signed_in_client: SignedInClient
) -> None:
    ada = await signed_in_client("ada@example.org")
    bo = await signed_in_client("bo@example.org")
    time = FakeTime()
    app.state.rate_limits.signed_in_per_user = RateLimiter(3, 60, clock=time)

    # `/auth/me` needs the user twice (for itself and for its transaction): one request, one hit.
    codes = [(await ada.get(ME)).status_code for _ in range(3)]
    time.now += 20
    refused = await ada.get("/api/v1/plans")

    assert codes == [200, 200, 200]
    assert refused.status_code == 429
    assert refused.json() == {"error": {"code": "rate_limited", "detail": None}}
    assert refused.headers["Retry-After"] == "40"
    assert (await bo.get(ME)).status_code == 200  # same address, another user
    time.now += 41
    assert (await ada.get(ME)).status_code == 200


async def test_a_refused_sync_stores_nothing_and_works_later(
    app: FastAPI, signed_in_client: SignedInClient
) -> None:
    ada = await signed_in_client("ada@example.org")
    time = FakeTime()
    app.state.rate_limits.signed_in_per_user = RateLimiter(1, 60, clock=time)
    empty: dict[str, Any] = {"sessions": [], "sets": []}
    assert (await ada.post("/api/v1/sync", json=empty)).status_code == 200

    # Refused as a whole, with no list of rejected items the phone could take as final.
    refused = await ada.post("/api/v1/sync", json=empty)
    time.now += 61

    assert refused.status_code == 429
    assert "rejected" not in refused.json()
    assert (await ada.post("/api/v1/sync", json=empty)).status_code == 200


async def test_the_signed_in_limit_is_600_a_minute(app: FastAPI) -> None:
    limiter = app.state.rate_limits.signed_in_per_user

    assert [limiter.hit("a") for _ in range(601)] == [True] * 600 + [False]
    assert limiter.retry_after("a") <= ONE_MINUTE


async def test_signing_out_is_never_refused_for_the_limit(
    app: FastAPI, signed_in_client: SignedInClient
) -> None:
    """The app clears the phone when someone signs out. A refusal would leave the session alive
    behind an app that looks signed out, for whoever opens it next."""
    ada = await signed_in_client("ada@example.org")
    app.state.rate_limits.signed_in_per_user = RateLimiter(1, 60)
    assert [(await ada.get(ME)).status_code for _ in range(2)] == [200, 429]

    assert (await ada.post("/api/v1/auth/logout")).status_code == 204
    assert (await ada.get(ME)).status_code == 401


async def test_requests_without_a_session_are_not_counted(
    app: FastAPI, api: httpx2.AsyncClient
) -> None:
    assert (await api.get(ME)).status_code == 401

    assert app.state.rate_limits.signed_in_per_user.tracked_keys() == 0


def quiet_limits(limits: RateLimits) -> None:
    """Give every limiter one key whose window has passed."""
    for each in fields(limits):
        time = FakeTime()
        limiter = RateLimiter(1, 60, clock=time)
        limiter.hit("203.0.113.9")
        time.now += 61
        setattr(limits, each.name, limiter)


def tracked(limits: RateLimits) -> dict[str, int]:
    return {each.name: getattr(limits, each.name).tracked_keys() for each in fields(limits)}


def test_sweep_covers_every_limiter_also_one_added_later() -> None:
    @dataclass
    class WithOneMore(RateLimits):
        new_one: RateLimiter = field(default_factory=lambda: RateLimiter(1, 60))

    limits = WithOneMore()
    quiet_limits(limits)
    assert set(tracked(limits).values()) == {1}
    assert "new_one" in tracked(limits)

    limits.sweep()

    assert set(tracked(limits).values()) == {0}


def test_every_limiter_belongs_to_rate_limits() -> None:
    """A limiter made anywhere else would never be swept, and nothing else would say so."""
    made_elsewhere = []
    package = Path(gymtracker.__file__).parent
    for path in package.rglob("*.py"):
        tree = ast.parse(path.read_text("utf-8"))
        allowed: set[ast.AST] = set()
        for node in ast.walk(tree):
            in_the_class = isinstance(node, ast.ClassDef) and node.name == "RateLimits"
            if in_the_class or (isinstance(node, ast.Call) and _called(node) == "RateLimits"):
                allowed.update(ast.walk(node))
        made_elsewhere += [
            f"{path.relative_to(package)}:{node.lineno}"
            for node in ast.walk(tree)
            if isinstance(node, ast.Call) and _called(node) == "RateLimiter" and node not in allowed
        ]

    assert made_elsewhere == []


def _called(call: ast.Call) -> str:
    return ast.unparse(call.func).rsplit(".", 1)[-1]


async def _swept(app: FastAPI) -> bool:
    limits = app.state.rate_limits
    quiet_limits(limits)
    for _ in range(100):
        await asyncio.sleep(0.02)
        if set(tracked(limits).values()) == {0}:
            return True
    return False


async def test_maintenance_sweeps_every_limiter(settings: Settings, clock: FakeClock) -> None:
    app = create_app(settings, now=clock, maintenance_interval_s=0.02)
    async with app.router.lifespan_context(app):
        assert await _swept(app)


async def test_limiters_are_swept_even_when_the_database_round_fails(
    settings: Settings, clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(_db: Any, _now: datetime) -> None:
        raise RuntimeError("no database")

    monkeypatch.setattr("gymtracker.demo.service.run_maintenance", broken)
    app = create_app(settings, now=clock, maintenance_interval_s=0.02)
    async with app.router.lifespan_context(app):
        assert await _swept(app)


async def test_limiters_are_swept_even_when_a_database_round_hangs(
    settings: Settings, clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    hung = asyncio.Event()

    async def never_ends(_db: Any, _now: datetime) -> None:
        hung.set()
        await asyncio.Event().wait()

    monkeypatch.setattr("gymtracker.demo.service.run_maintenance", never_ends)
    monkeypatch.setattr("gymtracker.demo.service.MAINTENANCE_TIMEOUT_S", 0.05)
    app = create_app(settings, now=clock, maintenance_interval_s=0.02)
    async with app.router.lifespan_context(app):
        await hung.wait()
        assert await _swept(app)


def test_no_key_outlives_its_window_by_more_than_15_minutes() -> None:
    """Between two sweeps lies one round, at its longest, and the pause after it."""
    assert MAINTENANCE_TIMEOUT_S + MAINTENANCE_INTERVAL_S < FIFTEEN_MINUTES
