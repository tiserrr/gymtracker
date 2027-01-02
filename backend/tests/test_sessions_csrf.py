"""Session cookie lifetime, logout, and CSRF protection."""

from datetime import timedelta

import httpx2
import pytest
from sqlalchemy import func, select, update

from conftest import FakeClock, SignedInClient, SignIn
from gymtracker.audit.models import AuditLog
from gymtracker.auth.models import AuthSession
from gymtracker.auth.sessions import prune_expired
from gymtracker.db.engine import system_db

ME = "/api/v1/auth/me"
LOGOUT = "/api/v1/auth/logout"
LOGOUT_OTHERS = "/api/v1/auth/logout-others"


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


async def test_a_sign_in_ends_after_90_days_however_often_it_is_used(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    await sign_in(api, "ada@example.org")
    for _ in range(8):
        clock.advance(days=10)
        assert (await api.get(ME)).status_code == 200

    # Ten days are left: that is what the browser and the database are told, not 30.
    clock.advance(hours=2)
    renewed = (await api.get(ME)).headers["set-cookie"].lower()
    left = timedelta(days=10) - timedelta(hours=2)
    assert f"max-age={int(left.total_seconds())}" in renewed
    assert (await stored_session()).expires_at == clock() + left

    clock.advance(days=9, hours=21)
    assert (await api.get(ME)).status_code == 200
    clock.advance(hours=1)
    assert (await api.get(ME)).status_code == 401
    # Signing in again starts another 90 days.
    await sign_in(api, "ada@example.org")
    assert (await api.get(ME)).status_code == 200


async def test_a_sign_in_from_before_the_limit_ends_after_90_days_too(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    """Its row says 30 days after the last use, as an older version wrote it."""
    await sign_in(api, "ada@example.org")
    async with system_db() as db:
        await db.execute(update(AuthSession).values(expires_at=clock() + timedelta(days=110)))

    clock.advance(days=89)
    assert (await api.get(ME)).status_code == 200
    async with system_db() as db:
        await db.execute(update(AuthSession).values(expires_at=clock() + timedelta(days=30)))
    clock.advance(days=1)
    assert (await api.get(ME)).status_code == 401
    async with system_db() as db:
        await prune_expired(db, clock())
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 0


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

    # Exempt, so the missing header is not what stops it: the demo itself answers.
    exempt = await api.post("/api/v1/demo")
    lookalike = await api.post("/api/v1/demo-evil")

    assert exempt.status_code == 200, exempt.text
    assert exempt.json()["is_demo"] is True
    assert lookalike.status_code == 403
    assert lookalike.json()["error"]["code"] == "csrf_failed"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/v1/me/export"),  # answers with its own JSONResponse (a download)
        ("POST", "/api/v1/me/terms"),  # answers with its own 204 Response
    ],
)
async def test_sliding_renewal_reaches_the_browser_on_every_route(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock, method: str, path: str
) -> None:
    me = await sign_in(api, "ada@example.org")
    clock.advance(hours=2)

    response = await api.request(method, path, headers={"X-CSRF-Token": me["csrf_token"]})

    assert response.status_code in (200, 204)
    renewed = [c for c in response.headers.get_list("set-cookie") if c.startswith("gt_session=")]
    assert len(renewed) == 1
    assert "max-age=2592000" in renewed[0].lower()


async def test_renewal_does_not_undo_a_sign_out(
    api: httpx2.AsyncClient, sign_in: SignIn, clock: FakeClock
) -> None:
    me = await sign_in(api, "ada@example.org")
    clock.advance(hours=2)  # the logout request also slides the session first

    response = await api.post(LOGOUT, headers={"X-CSRF-Token": me["csrf_token"]})

    cookies = [c for c in response.headers.get_list("set-cookie") if c.startswith("gt_session=")]
    assert cookies == [c for c in cookies if c.startswith('gt_session=""')]
    assert len(cookies) == 1


SIGN_IN_POSTS = [
    ("/api/v1/auth/email/start", {"email": "ada@example.org"}),
    ("/api/v1/auth/email/verify", {"token": "not-a-real-token"}),
    ("/api/v1/demo", None),
]


@pytest.mark.parametrize(("path", "body"), SIGN_IN_POSTS)
@pytest.mark.parametrize(
    "headers",
    [
        pytest.param({"Sec-Fetch-Site": "cross-site"}, id="cross-site"),
        pytest.param({"Sec-Fetch-Site": "same-site"}, id="same-site"),  # a sibling subdomain
        pytest.param({"Origin": "https://evil.example"}, id="foreign-origin-old-browser"),
    ],
)
async def test_sign_in_posts_from_another_site_are_refused(
    api: httpx2.AsyncClient, path: str, body: dict[str, str] | None, headers: dict[str, str]
) -> None:
    """Login CSRF: a hostile page must not sign the visitor in to an account of its choosing.
    These routes have no CSRF token yet, so the browser's own fetch metadata decides."""
    response = await api.post(path, json=body, headers=headers)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_failed"


@pytest.mark.parametrize(
    "headers",
    [
        pytest.param({"Sec-Fetch-Site": "same-origin", "Origin": "https://testserver"}, id="app"),
        # Dev and e2e: the page is served on another port and proxies /api, so the browser
        # still reports same-origin; Origin is only checked when fetch metadata is missing.
        pytest.param(
            {"Sec-Fetch-Site": "same-origin", "Origin": "http://localhost:5181"}, id="proxied"
        ),
        pytest.param({"Origin": "https://testserver"}, id="old-browser-same-origin"),
        pytest.param({}, id="not-a-browser"),
    ],
)
async def test_sign_in_posts_from_the_app_are_allowed(
    api: httpx2.AsyncClient, headers: dict[str, str]
) -> None:
    response = await api.post(
        "/api/v1/auth/email/start", json={"email": "ada@example.org"}, headers=headers
    )

    assert response.status_code == 202


# --- Signing out everywhere else ------------------------------------------------------------


async def test_signing_out_other_devices_keeps_this_one(
    api: httpx2.AsyncClient, signed_in_client: SignedInClient
) -> None:
    phone, laptop, tablet = [await signed_in_client("ada@example.org") for _ in range(3)]

    answer = await phone.post(LOGOUT_OTHERS)

    assert (answer.status_code, answer.json()) == (200, {"ended": 2})
    assert "set-cookie" not in answer.headers
    assert (await phone.get(ME)).status_code == 200
    assert [(await http.get(ME)).status_code for http in (laptop, tablet)] == [401, 401]
    async with system_db() as db:
        newest = (await db.scalars(select(AuditLog).order_by(AuditLog.at.desc()))).first()
    assert newest is not None
    assert (newest.action, newest.target, newest.meta) == ("other_devices_signed_out", None, None)

    # Nobody else is left. The person can sign in there again.
    assert (await phone.post(LOGOUT_OTHERS)).json() == {"ended": 0}
    again = await signed_in_client("ada@example.org")
    assert (await again.get(ME)).status_code == 200


async def test_signing_out_other_devices_needs_the_csrf_token(
    api: httpx2.AsyncClient, sign_in: SignIn, signed_in_client: SignedInClient
) -> None:
    laptop = await signed_in_client("ada@example.org")
    await sign_in(api, "ada@example.org")

    refused = await api.post(LOGOUT_OTHERS)

    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "csrf_failed"
    assert (await laptop.get(ME)).status_code == 200
