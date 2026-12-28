"""A sign-in link remembers one yes or no: was the person connecting an agent?

The browser that opens the link may not be the one the agent waits in. Only this mark can tell it.
"""

import logging

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from conftest import FakeClock, Mailbox, MakeUser
from gymtracker.auth.models import LoginToken
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.main import create_app

START = "/api/v1/auth/email/start"
VERIFY = "/api/v1/auth/email/verify"


@pytest.fixture
def agents_enabled() -> bool:
    return True


@pytest.fixture
def app(settings: Settings, clock: FakeClock, agents_enabled: bool) -> FastAPI:
    changed = settings.model_copy(update={"agents_enabled": agents_enabled})
    return create_app(changed, now=clock, maintenance_interval_s=None)


async def verified(api: httpx2.AsyncClient, mailbox: Mailbox, **sent: object) -> httpx2.Response:
    started = await api.post(START, json={"email": "ada@example.org", **sent})
    assert started.status_code == 202, started.text
    token = await mailbox.last_token("ada@example.org")
    return await api.post(VERIFY, json={"token": token})


@pytest.mark.parametrize(
    ("sent", "mark"),
    [({"connecting_agent": True}, True), ({"connecting_agent": False}, False), ({}, False)],
)
async def test_the_link_says_whether_an_agent_was_being_connected(
    api: httpx2.AsyncClient, mailbox: Mailbox, sent: dict[str, bool], mark: bool
) -> None:
    answer = await verified(api, mailbox, **sent)

    assert answer.status_code == 200
    assert answer.json()["connecting_agent"] is mark
    # It is of this one link: who is signed in does not have it.
    assert "connecting_agent" not in (await api.get("/api/v1/auth/me")).json()


@pytest.mark.parametrize("agents_enabled", [False])
async def test_there_is_no_mark_while_agents_are_switched_off(
    api: httpx2.AsyncClient, mailbox: Mailbox
) -> None:
    answer = await verified(api, mailbox, connecting_agent=True)

    assert answer.json()["connecting_agent"] is False


async def test_the_mark_is_a_yes_or_no_and_nothing_else(api: httpx2.AsyncClient) -> None:
    """No request id, no address and no agent's name can be kept with it."""
    for odd in ("5f0e8c1a-0000-4000-8000-000000000001", "https://agent.example/", {"id": 1}, None):
        refused = await api.post(START, json={"email": "ada@example.org", "connecting_agent": odd})
        assert refused.status_code == 422

    async with system_db() as db:
        assert list(await db.scalars(select(LoginToken))) == []


async def test_the_mark_says_nothing_about_accounts(
    api: httpx2.AsyncClient,
    make_user: MakeUser,
    mailbox: Mailbox,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await make_user("known@example.org")
    caplog.set_level(logging.DEBUG, logger="gymtracker")

    answers = [
        await api.post(START, json={"email": email, "connecting_agent": mark})
        for email in ("known@example.org", "nobody@example.org")
        for mark in (True, False)
    ]

    assert {(answer.status_code, answer.content) for answer in answers} == {(202, b"")}
    assert len({tuple(sorted(a.headers.items())) for a in answers}) == 1
    # Both got a link, and a used one says no more with the mark than without.
    token = await mailbox.last_token("nobody@example.org")
    assert (await api.post(VERIFY, json={"token": token})).status_code == 200
    used = await api.post(VERIFY, json={"token": token})
    assert used.json() == {"error": {"code": "link_used", "detail": None}}
    assert "connecting" not in caplog.text
