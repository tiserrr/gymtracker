"""The in-memory rate limiter and the client-IP rule."""

import httpx2
from fastapi import FastAPI
from starlette.requests import Request

from conftest import FakeClock
from gymtracker.clientip import client_ip
from gymtracker.config import Settings
from gymtracker.main import create_app
from gymtracker.ratelimit import RateLimiter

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
