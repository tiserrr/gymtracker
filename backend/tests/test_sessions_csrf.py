"""Session cookie lifetime, logout, and CSRF protection."""

from datetime import timedelta

import httpx2
from sqlalchemy import func, select

from conftest import FakeClock, SignIn
from gymtracker.audit.models import AuditLog
from gymtracker.auth.models import AuthSession
from gymtracker.db.engine import system_db

ME = "/api/v1/auth/me"
LOGOUT = "/api/v1/auth/logout"


async def stored_session() -> AuthSession:
    async with system_db() as db:
        return (await db.scalars(select(AuthSession))).one()


async def test_me_without_cookie_is_401(api: httpx2.AsyncClient) -> None:
    response = await api.get(ME)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_signed_in"


async def test_post_without_csrf_rejected(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    me = await sign_in(api, "ada@example.org")

    missing = await api.post(LOGOUT)
    wrong = await api.post(LOGOUT, headers={"X-CSRF-Token": "x" * len(me["csrf_token"])})

    for response in (missing, wrong):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "csrf_failed"
    # Still signed in: the rejected requests did nothing.
    assert (await api.get(ME)).status_code == 200

    ok = await api.post(LOGOUT, headers={"X-CSRF-Token": me["csrf_token"]})
    assert ok.status_code == 204


async def test_get_needs_no_csrf_header(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    await sign_in(api, "ada@example.org")

    assert (await api.get(ME)).status_code == 200


async def test_sign_in_endpoints_are_csrf_exempt(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    # A signed-in browser can start another sign-in without a token (it has none to send for
    # a different account). The helper posts to both exempt endpoints with no CSRF header.
    await sign_in(api, "ada@example.org")

    assert (await sign_in(api, "bo@example.org"))["email"] == "bo@example.org"


async def test_forged_cookie_is_401_not_403(
    api: httpx2.AsyncClient,
) -> None:
    api.cookies.set("gt_session", "forged", domain="testserver")

    response = await api.post(LOGOUT)

    # A forged cookie matches no session, so the route answers 401, not 403.
    assert response.status_code == 401


async def test_logout_deletes_session_and_clears_cookie(
    api: httpx2.AsyncClient, sign_in: SignIn
) -> None:
    me = await sign_in(api, "ada@example.org")

    response = await api.post(LOGOUT, headers={"X-CSRF-Token": me["csrf_token"]})

    assert response.status_code == 204
    assert 'gt_session=""' in response.headers["set-cookie"]
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 0
        actions = (await db.scalars(select(AuditLog.action).order_by(AuditLog.at))).all()
    assert actions == ["sign_in", "sign_out"]
    assert (await api.get(ME)).status_code == 401


async def test_old_cookie_is_dead_after_logout(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    me = await sign_in(api, "ada@example.org")
    old_cookie = api.cookies["gt_session"]
    await api.post(LOGOUT, headers={"X-CSRF-Token": me["csrf_token"]})

    api.cookies.set("gt_session", old_cookie, domain="testserver")

    assert (await api.get(ME)).status_code == 401


async def test_session_is_30_days_and_slides_after_an_hour(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    await sign_in(api, "ada@example.org")
    first = await stored_session()
    assert first.expires_at == clock() + timedelta(days=30)

    clock.advance(minutes=59)
    await api.get(ME)
    assert (await stored_session()).expires_at == first.expires_at

    clock.advance(minutes=2)
    await api.get(ME)
    slid = await stored_session()
    assert slid.expires_at == clock() + timedelta(days=30)
    assert slid.last_seen_at == clock()


async def test_sliding_session_outlives_30_days_of_regular_use(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    await sign_in(api, "ada@example.org")

    for _ in range(4):
        clock.advance(days=10)
        assert (await api.get(ME)).status_code == 200


async def test_expired_session_is_401(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    await sign_in(api, "ada@example.org")

    clock.advance(days=30, seconds=1)

    response = await api.get(ME)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_signed_in"


async def test_csrf_exemption_covers_exactly_the_demo_route(
    api: httpx2.AsyncClient, sign_in: SignIn
) -> None:
    await sign_in(api, "ada@example.org")

    # Exempt, so the missing header is not what stops it (there is no such route yet: 404/405).
    exempt = await api.post("/api/v1/demo")
    lookalike = await api.post("/api/v1/demo-evil")

    assert exempt.status_code != 403
    assert lookalike.status_code == 403
    assert lookalike.json()["error"]["code"] == "csrf_failed"
