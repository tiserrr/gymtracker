"""Emailed sign-in links: start, verify, single use, expiry, and what must not leak."""

import asyncio
import logging
from datetime import UTC, datetime
from email.message import EmailMessage
from typing import Any

import aiosmtplib
import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select

from conftest import FakeClock, Mailbox, MakeUser, SignIn
from gymtracker.audit.models import AuditLog
from gymtracker.auth.models import AuthSession
from gymtracker.db.engine import system_db
from gymtracker.email.sender import ConsoleEmailSender, SmtpEmailSender
from gymtracker.users.models import User

START = "/api/v1/auth/email/start"
VERIFY = "/api/v1/auth/email/verify"


async def test_start_always_202_even_for_unknown_email(
    api: httpx2.AsyncClient, make_user: MakeUser
) -> None:
    await make_user("known@example.org")

    known = await api.post(START, json={"email": "known@example.org"})
    unknown = await api.post(START, json={"email": "nobody@example.org"})

    assert known.status_code == unknown.status_code == 202
    assert known.content == unknown.content


async def test_start_sends_a_fragment_link_and_creates_no_user(
    api: httpx2.AsyncClient, mailbox: Mailbox
) -> None:
    await api.post(START, json={"email": "new@example.org"})

    # last_token only matches `/auth/verify#token=...`: the token is in the fragment.
    assert await mailbox.last_token("new@example.org")
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 0


async def test_start_rejects_a_malformed_email(api: httpx2.AsyncClient) -> None:
    response = await api.post(START, json={"email": "not-an-email"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_verify_signs_in_and_sets_cookie(
    api: httpx2.AsyncClient, sign_in: SignIn, mailbox: Mailbox
) -> None:
    await api.post(START, json={"email": "Ada@Example.org"})
    token = await mailbox.last_token("ada@example.org")

    verified = await api.post(VERIFY, json={"token": token})

    assert verified.status_code == 200
    cookie = verified.headers["set-cookie"]
    assert cookie.startswith("gt_session=")
    assert {"HttpOnly", "Secure", "SameSite=lax", "Path=/"} <= {
        part.strip() for part in cookie.split(";")
    }
    me = (await api.get("/api/v1/auth/me")).json()
    assert me["email"] == "ada@example.org"
    assert me | {"connecting_agent": False} == verified.json()
    assert me["is_demo"] is False
    assert me["needs_terms"] is True
    assert me["health_consent"] is False
    assert me["csrf_token"]
    assert me["settings"]["units"] == "kg"
    assert me["settings"]["timezone"] == "UTC"
    assert me["settings"]["increments"]["barbell"] == 2.5


async def test_signing_in_twice_reuses_the_user(api: httpx2.AsyncClient, sign_in: SignIn) -> None:
    first = await sign_in(api, "ada@example.org")
    second = await sign_in(api, "ada@example.org")

    assert first["id"] == second["id"]
    assert first["csrf_token"] != second["csrf_token"]


async def test_link_is_single_use(api: httpx2.AsyncClient, mailbox: Mailbox) -> None:
    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")

    assert (await api.post(VERIFY, json={"token": token})).status_code == 200
    second = await api.post(VERIFY, json={"token": token})

    assert second.status_code == 400
    assert second.json()["error"]["code"] == "link_used"


async def test_link_expires_after_15_minutes(
    api: httpx2.AsyncClient, mailbox: Mailbox, clock: FakeClock
) -> None:
    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")

    clock.advance(minutes=15, seconds=1)
    response = await api.post(VERIFY, json={"token": token})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "link_expired"


async def test_link_still_works_just_before_15_minutes(
    api: httpx2.AsyncClient, mailbox: Mailbox, clock: FakeClock
) -> None:
    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")

    clock.advance(minutes=14, seconds=59)

    assert (await api.post(VERIFY, json={"token": token})).status_code == 200


async def test_unknown_token_is_invalid(api: httpx2.AsyncClient) -> None:
    response = await api.post(VERIFY, json={"token": "not-a-token-we-issued"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "link_invalid"


async def test_failed_verify_sets_no_cookie_and_creates_no_user(
    api: httpx2.AsyncClient,
) -> None:
    response = await api.post(VERIFY, json={"token": "nope"})

    assert "set-cookie" not in response.headers
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 0


async def test_token_not_in_logs(
    api: httpx2.AsyncClient, mailbox: Mailbox, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")
    await api.post(VERIFY, json={"token": token})

    assert token not in caplog.text
    assert "ada@example.org" not in caplog.text


async def test_sign_in_audited_without_token_or_email(
    api: httpx2.AsyncClient, mailbox: Mailbox
) -> None:
    await api.post(START, json={"email": "ada@example.org"})
    token = await mailbox.last_token("ada@example.org")
    me = (await api.post(VERIFY, json={"token": token})).json()

    async with system_db() as db:
        rows = (await db.scalars(select(AuditLog))).all()

    assert [row.action for row in rows] == ["sign_in"]
    assert str(rows[0].actor_user_id) == me["id"]
    assert rows[0].meta == {"provider": "email"}
    assert token not in str(rows[0].meta)
    assert "ada@example.org" not in str(rows[0].meta)
    assert rows[0].target is None


async def test_email_start_rate_limited(api: httpx2.AsyncClient) -> None:
    for _ in range(5):
        assert (await api.post(START, json={"email": "ada@example.org"})).status_code == 202

    sixth = await api.post(START, json={"email": "Ada@example.org"})

    assert sixth.status_code == 429
    assert sixth.json()["error"]["code"] == "rate_limited"
    assert int(sixth.headers["retry-after"]) > 0
    # Another address from the same IP is not affected.
    assert (await api.post(START, json={"email": "bo@example.org"})).status_code == 202


async def test_console_sender_logs_only_the_subject_outside_dev(
    caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str]
) -> None:
    caplog.set_level(logging.DEBUG)

    await ConsoleEmailSender(show_body=False).send(
        "ada@example.org", "Subject", "link https://x/auth/verify#token=SECRET", "<p>html</p>"
    )

    assert "SECRET" not in caplog.text
    assert "ada@example.org" not in caplog.text
    assert capsys.readouterr().out == ""


async def test_console_sender_prints_the_link_in_dev(capsys: pytest.CaptureFixture[str]) -> None:
    await ConsoleEmailSender(show_body=True).send(
        "ada@example.org", "Subject", "link https://x/auth/verify#token=SECRET", "<p>html</p>"
    )

    assert "token=SECRET" in capsys.readouterr().out


@pytest.mark.parametrize(
    "email",
    ["a,b@example.org", "<a>@example.org", 'a"b@example.org', "(a)@example.org", "a b@example.org"],
)
async def test_start_rejects_characters_that_could_add_recipients(
    api: httpx2.AsyncClient, email: str
) -> None:
    response = await api.post(START, json={"email": email})

    assert response.status_code == 422


async def test_deleted_account_cannot_sign_in(
    api: httpx2.AsyncClient, mailbox: Mailbox, make_user: MakeUser
) -> None:
    user = await make_user("gone@example.org")
    async with system_db() as db:
        (await db.get_one(User, user.id)).deleted_at = datetime(2026, 12, 1, tzinfo=UTC)
    await api.post(START, json={"email": "gone@example.org"})
    token = await mailbox.last_token("gone@example.org")

    response = await api.post(VERIFY, json={"token": token})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "account_deleted"
    assert "set-cookie" not in response.headers


async def test_smtp_sender_names_the_recipient_explicitly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: dict[str, Any] = {}

    async def fake_send(message: EmailMessage, **kwargs: Any) -> None:
        sent.update(kwargs, message=message)

    monkeypatch.setattr(aiosmtplib, "send", fake_send)
    sender = SmtpEmailSender(
        host="h", port=25, from_address="f@example.org", username=None, password=None,
        starttls=False,
    )  # fmt: skip

    await sender.send("ada@example.org", "Hi", "text", "<p>html</p>")

    assert sent["recipients"] == ["ada@example.org"]


async def test_one_link_spent_twice_at_once_signs_in_once(app: FastAPI, mailbox: Mailbox) -> None:
    """Two tabs (or a mail scanner and the user) open the same link at the same moment: the
    row lock in `spend_link` lets exactly one through."""
    transport = httpx2.ASGITransport(app=app, client=("203.0.113.9", 50000))
    async with (
        httpx2.AsyncClient(transport=transport, base_url="https://testserver") as first,
        httpx2.AsyncClient(transport=transport, base_url="https://testserver") as second,
    ):
        await first.post(START, json={"email": "ada@example.org"})
        token = await mailbox.last_token("ada@example.org")

        answers = await asyncio.gather(
            first.post(VERIFY, json={"token": token}), second.post(VERIFY, json={"token": token})
        )

    assert sorted(answer.status_code for answer in answers) == [200, 400]
    refused = next(answer for answer in answers if answer.status_code == 400)
    assert refused.json()["error"]["code"] == "link_used"
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 1


async def test_signing_in_again_ends_the_previous_session(
    api: httpx2.AsyncClient, sign_in: SignIn
) -> None:
    await sign_in(api, "ada@example.org")
    old_cookie = api.cookies["gt_session"]

    await sign_in(api, "bo@example.org")  # same browser, another account

    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 1
    api.cookies.clear()
    api.cookies.set("gt_session", old_cookie, domain="testserver")
    assert (await api.get("/api/v1/auth/me")).status_code == 401
