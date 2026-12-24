"""One log line per refusal: a code and the route's pattern, and nothing about who or what.

Refusals of the Google sign-in are checked in `test_auth_google.py`, and "not found" for every
route that takes another user's id in `security/test_cross_user.py`.
"""

import logging
from uuid import uuid4

import httpx2
import pytest
from fastapi import FastAPI

from conftest import Mailbox, SignedInClient, SignIn, refusals
from gymtracker.ratelimit import RateLimiter

VERIFY = "/api/v1/auth/email/verify"
START = "/api/v1/auth/email/start"
LOGOUT = "/api/v1/auth/logout"


async def test_a_failed_email_sign_in(
    api: httpx2.AsyncClient, mailbox: Mailbox, caplog: pytest.LogCaptureFixture
) -> None:
    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")
    assert (await api.post(VERIFY, json={"token": token})).status_code == 200
    assert refusals(caplog) == []  # a sign-in that works is in the audit log, not here

    await api.post(VERIFY, json={"token": token})
    await api.post(VERIFY, json={"token": "never-issued"})

    assert refusals(caplog) == [
        f"Refused: link_used at {VERIFY}",
        f"Refused: link_invalid at {VERIFY}",
    ]


async def test_a_write_without_the_csrf_token(
    api: httpx2.AsyncClient, sign_in: SignIn, caplog: pytest.LogCaptureFixture
) -> None:
    await sign_in(api, "ada@example.org")
    plan = uuid4()

    await api.post(LOGOUT)
    await api.patch(f"/api/v1/plans/{plan}", json={})

    # Refused before the route is chosen, and still named by its pattern.
    assert refusals(caplog) == [
        f"Refused: csrf_failed at {LOGOUT}",
        "Refused: csrf_failed at /api/v1/plans/{plan_id}",
    ]


async def test_a_sign_in_posted_by_another_site(
    api: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    await api.post("/api/v1/demo", headers={"Sec-Fetch-Site": "cross-site"})

    assert refusals(caplog) == ["Refused: csrf_failed at /api/v1/demo"]


async def test_a_path_that_is_no_route_is_not_written_out(
    api: httpx2.AsyncClient, sign_in: SignIn, caplog: pytest.LogCaptureFixture
) -> None:
    """The path is the caller's own text: it could hold an address, a token or a line break."""
    await sign_in(api, "ada@example.org")

    await api.post("/api/v1/ada@example.org")

    assert refusals(caplog) == ["Refused: csrf_failed at no route"]


async def test_rate_limits(
    app: FastAPI, signed_in_client: SignedInClient, caplog: pytest.LogCaptureFixture
) -> None:
    http = await signed_in_client("ada@example.org")
    app.state.rate_limits.email_start_per_ip = RateLimiter(1, 60)
    app.state.rate_limits.signed_in_per_user = RateLimiter(1, 60)

    for _ in range(2):
        await http.post(START, json={"email": "ada@example.org"})
    await http.get("/api/v1/plans")
    await http.get(f"/api/v1/plans/{uuid4()}")

    assert refusals(caplog) == [
        f"Refused: rate_limited at {START}",
        "Refused: rate_limited at /api/v1/plans/{plan_id}",
    ]


async def test_nothing_about_the_caller_is_logged(
    signed_in_client: SignedInClient, caplog: pytest.LogCaptureFixture
) -> None:
    http = await signed_in_client("ada@example.org")
    user_id = (await http.get("/api/v1/auth/me")).json()["id"]
    plan = str(uuid4())
    cookie, csrf = http.cookies["gt_session"], http.headers["X-CSRF-Token"]
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    await http.get(f"/api/v1/plans/{plan}")
    await http.post(VERIFY, json={"token": "never-issued-4711"})
    del http.headers["X-CSRF-Token"]
    await http.delete(f"/api/v1/plans/{plan}")

    ours = [record for record in caplog.records if record.name.startswith("gymtracker")]
    text = "\n".join(record.getMessage() for record in ours)
    assert len(refusals(caplog)) == len(ours) == 3
    for private in (user_id, plan, cookie, csrf, "never-issued-4711", "ada@", "203.0.113.9"):
        assert private not in text


async def test_everyday_answers_are_not_refusals(
    api: httpx2.AsyncClient, sign_in: SignIn, caplog: pytest.LogCaptureFixture
) -> None:
    """Logged, these would bury the lines that mean something: the app asks who is signed in on
    every visit, and scanners try addresses that do not exist."""
    signed_out = await api.get("/api/v1/auth/me")
    await sign_in(api, "ada@example.org")
    no_route = await api.get("/api/v1/wp-admin")
    empty_month = await api.get("/api/v1/progress/months/2026-01")
    invalid = await api.post(START, json={"email": "not an address"})

    codes = [r.status_code for r in (signed_out, no_route, empty_month, invalid)]
    assert codes == [401, 404, 404, 422]
    assert refusals(caplog) == []
