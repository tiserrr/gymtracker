"""About you through the page's routes: writing, clashes, clearing, "Put back", what is new, the
consent of its own for Pain and limits, and what stays possible with agents switched off."""

import logging
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock, SignedInClient
from gymtracker.about.service import Answer, AnswerIn, save_from_agent
from gymtracker.audit.models import AuditLog
from gymtracker.config import Settings
from gymtracker.db.engine import system_db, user_db
from gymtracker.main import create_app

ABOUT = "/api/v1/me/about"
CONSENT = "/api/v1/me/about/consent"
WRIST = "The right wrist gets sore in long planks."


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


async def about(http: httpx2.AsyncClient) -> dict[str, Any]:
    response = await http.get(ABOUT)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def answer(http: httpx2.AsyncClient, topic: str) -> dict[str, Any] | None:
    return next((a for a in (await about(http))["answers"] if a["topic"] == topic), None)


async def write(
    http: httpx2.AsyncClient, topic: str, words: str, version: str | None = None
) -> dict[str, Any]:
    response = await http.put(ABOUT, json={"topic": topic, "text": words, "version": version})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def clear(http: httpx2.AsyncClient, topic: str) -> None:
    """What the page does: clear the answer it shows, or, with none there, one it showed before."""
    found = await answer(http, topic)
    version = found["version"] if found else str(uuid4())
    response = await http.request("DELETE", ABOUT, json={"topic": topic, "version": version})
    assert response.status_code == 204, response.text


async def consent_is_on(http: httpx2.AsyncClient) -> bool:
    response = await http.get(CONSENT)
    assert response.status_code == 200, response.text
    assert list(response.json()) == ["limits"]  # and nothing about an answer
    on: bool = response.json()["limits"]
    return on


async def user_id(http: httpx2.AsyncClient) -> UUID:
    return UUID((await http.get("/api/v1/auth/me")).json()["id"])


async def agent_writes(
    http: httpx2.AsyncClient, clock: FakeClock, topic: str, words: str, version: str | None = None
) -> None:
    person = await user_id(http)
    sent = AnswerIn.model_validate({"topic": topic, "text": words, "version": version})
    async with user_db(person) as db:
        await save_from_agent(db, person, "Claude", [sent], clock())


def code(response: httpx2.Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


# --- Reading and writing --------------------------------------------------------------------


async def test_nobody_has_answers_or_the_consent_at_first(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    assert await about(ada) == {"answers": [], "limits_consent": False}


async def test_an_answer_says_who_wrote_it_and_when(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")

    saved = await write(ada, "goal", "  Get stronger.\n")

    assert UUID(saved.pop("version"))
    assert saved == {
        "topic": "goal",
        "text": "Get stronger.",
        "written_by": "you",
        "agent": None,
        "written_at": clock().isoformat().replace("+00:00", "Z"),
        "seen": True,
        "before": None,
    }


async def test_answers_come_in_the_order_of_the_page(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    for topic in ("likes", "place", "goal", "days", "experience"):
        await write(ada, topic, "Something.")

    topics = [a["topic"] for a in (await about(ada))["answers"]]

    assert topics == ["goal", "experience", "days", "place", "likes"]


@pytest.mark.parametrize(
    "change",
    [
        {"text": ""},
        {"text": "   \n "},
        {"text": "x" * 501},
        {"text": "nul \u0000 inside"},
        {"text": "\u200b"},
        {"topic": "weight"},
        {"version": "1"},
        {"writer": "Claude"},
    ],
    ids=["empty", "blank", "long", "nul", "invisible", "topic", "version", "extra"],
)
async def test_what_cannot_be_an_answer_is_refused(
    signed_in_client: SignedInClient, change: dict[str, Any]
) -> None:
    ada = await signed_in_client("ada@example.org")

    response = await ada.put(
        ABOUT, json={"topic": "goal", "text": "Get stronger.", "version": None, **change}
    )

    assert code(response) == (422, "invalid_input")
    assert (await about(ada))["answers"] == []


async def test_the_version_read_must_be_said(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    response = await ada.put(ABOUT, json={"topic": "goal", "text": "Get stronger."})

    assert code(response) == (422, "invalid_input")


async def test_500_characters_fit(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    assert (await write(ada, "goal", " " + "ü" * 500 + " "))["text"] == "ü" * 500


async def test_nothing_newer_is_overwritten(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    first = await write(ada, "goal", "Get stronger.")
    second = await write(ada, "goal", "Ten pull-ups.", first["version"])

    for old in (first["version"], None, str(uuid4())):
        clash = await ada.put(ABOUT, json={"topic": "goal", "text": "Run.", "version": old})
        assert code(clash) == (409, "about_changed")
        assert clash.json()["error"]["detail"] == {"current": second}
    assert await answer(ada, "goal") == second


async def test_an_answer_cleared_meanwhile_is_a_clash_too(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    first = await write(ada, "goal", "Get stronger.")
    await clear(ada, "goal")

    clash = await ada.put(
        ABOUT, json={"topic": "goal", "text": "Ten pull-ups.", "version": first["version"]}
    )

    assert code(clash) == (409, "about_changed")
    assert clash.json()["error"]["detail"] == {"current": None}


async def test_a_version_never_comes_back(signed_in_client: SignedInClient) -> None:
    """A version read before "Clear" must not fit the answer written after it."""
    ada = await signed_in_client("ada@example.org")
    first = await write(ada, "goal", "Get stronger.")
    await clear(ada, "goal")
    again = await write(ada, "goal", "Get stronger.")

    assert again["version"] != first["version"]


async def test_saving_the_same_text_changes_nothing(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    first = await write(ada, "goal", "Get stronger.")
    clock.advance(hours=1)

    assert await write(ada, "goal", "Get stronger. ") == first  # as after a lost answer


# --- After an agent -------------------------------------------------------------------------


async def test_what_an_agent_wrote_is_new_until_it_was_seen(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    await agent_writes(ada, clock, "goal", "Get stronger.")
    await agent_writes(ada, clock, "days", "Three days.")
    goal, days = (await about(ada))["answers"]
    assert (goal["written_by"], goal["agent"], goal["seen"]) == ("agent", "Claude", False)

    seen = await ada.post(f"{ABOUT}/seen", json={"versions": [goal["version"]]})

    assert seen.status_code == 204
    assert await answer(ada, "goal") == {**goal, "seen": True}  # also the same version
    assert await answer(ada, "days") == days


async def test_an_older_look_does_not_count_for_newer_words(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    await agent_writes(ada, clock, "goal", "Get stronger.")
    [shown] = (await about(ada))["answers"]
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", shown["version"])

    await ada.post(f"{ABOUT}/seen", json={"versions": [shown["version"]]})

    assert (await answer(ada, "goal") or {})["seen"] is False


async def test_put_back_returns_the_words_from_before(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    mine = await write(ada, "goal", "Get stronger.")
    clock.advance(days=3)
    await agent_writes(ada, clock, "goal", "Lose the belly.", mine["version"])
    theirs = await answer(ada, "goal")
    assert theirs is not None
    assert theirs["before"] == {
        "text": "Get stronger.",
        "written_by": "you",
        "agent": None,
        "written_at": mine["written_at"],
    }
    request = {"topic": "goal", "version": theirs["version"]}

    back = await ada.post(f"{ABOUT}/put-back", json=request)

    assert back.status_code == 200
    version = back.json()["version"]
    assert back.json() == {**mine, "version": version}  # its writer and its date too
    assert version not in (mine["version"], theirs["version"])
    # One step, not a history. The same request again is about a version that is gone.
    twice = await ada.post(f"{ABOUT}/put-back", json={**request, "version": version})
    assert code(twice) == (409, "nothing_to_put_back")
    old = await ada.post(f"{ABOUT}/put-back", json=request)
    assert code(old) == (409, "about_changed")
    assert old.json()["error"]["detail"] == {"current": back.json()}


async def test_put_back_an_agents_words(signed_in_client: SignedInClient, clock: FakeClock) -> None:
    ada = await signed_in_client("ada@example.org")
    await agent_writes(ada, clock, "goal", "Get stronger.")
    [first] = (await about(ada))["answers"]
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", first["version"])
    [second] = (await about(ada))["answers"]

    back = await ada.post(f"{ABOUT}/put-back", json={"topic": "goal", "version": second["version"]})

    body = back.json()
    assert (body["text"], body["agent"], body["seen"]) == ("Get stronger.", "Claude", True)


async def test_the_persons_own_words_settle_it(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    """The text before is there to take back what an agent did, so it goes once they wrote."""
    ada = await signed_in_client("ada@example.org")
    mine = await write(ada, "goal", "Get stronger.")
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", mine["version"])
    theirs = await answer(ada, "goal") or {}

    settled = await write(ada, "goal", "Five pull-ups.", theirs["version"])

    assert (settled["written_by"], settled["agent"], settled["before"]) == ("you", None, None)


async def test_clear_leaves_an_answer_newer_than_the_one_on_the_screen(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    shown = await write(ada, "goal", "Get stronger.")
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", shown["version"])
    newer = await answer(ada, "goal")

    response = await ada.request(
        "DELETE", ABOUT, json={"topic": "goal", "version": shown["version"]}
    )

    assert code(response) == (409, "about_changed")
    assert response.json()["error"]["detail"] == {"current": newer}
    assert await answer(ada, "goal") == newer


async def test_clear_must_name_the_version(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    mine = await write(ada, "goal", "Get stronger.")

    for body in ({"topic": "goal"}, {"topic": "goal", "version": None}):
        response = await ada.request("DELETE", ABOUT, json=body)
        assert response.status_code == 422, body

    assert await answer(ada, "goal") == mine


async def test_clear_deletes_the_answer_and_the_one_before(
    signed_in_client: SignedInClient, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    ada = await signed_in_client("ada@example.org")
    mine = await write(ada, "goal", "Get stronger.")
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", mine["version"])
    await write(ada, "days", "Three days.")

    await clear(ada, "goal")
    await clear(ada, "goal")  # nothing there is as good as cleared

    async with owner_engine.connect() as conn:
        rows = (await conn.execute(text("SELECT topic FROM about_answers"))).scalars().all()
    assert rows == ["days"]


# --- Pain and limits ------------------------------------------------------------------------


async def test_the_consent_can_be_asked_alone(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    await ada.post("/api/v1/me/consent/health")  # the consent for pain scores is another one

    assert not await consent_is_on(ada)
    await ada.post(CONSENT)

    assert await consent_is_on(ada)


async def test_limits_need_their_own_consent(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    await ada.post("/api/v1/me/consent/health")  # for pain scores: it does not cover this
    body = {"topic": "limits", "text": WRIST, "version": None}

    assert code(await ada.put(ABOUT, json=body)) == (409, "limits_consent_required")
    assert await about(ada) == {"answers": [], "limits_consent": False}

    assert (await ada.post(CONSENT)).status_code == 204
    assert (await ada.put(ABOUT, json=body)).status_code == 200
    assert (await about(ada))["limits_consent"] is True


async def test_withdrawing_deletes_limits_and_nothing_else(
    signed_in_client: SignedInClient, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    for http in (ada, ben):
        await http.post(CONSENT)
        await http.post("/api/v1/me/consent/health")
        mine = await write(http, "limits", WRIST)
        await agent_writes(http, clock, "limits", "Both wrists.", mine["version"])
        await write(http, "goal", "Get stronger.")

    assert (await ada.delete(CONSENT)).status_code == 204
    assert (await ada.delete(CONSENT)).status_code == 204

    left = await about(ada)
    assert left["limits_consent"] is False
    assert [a["topic"] for a in left["answers"]] == ["goal"]
    assert (await ada.get("/api/v1/auth/me")).json()["health_consent"] is True
    assert [a["topic"] for a in (await about(ben))["answers"]] == ["goal", "limits"]
    async with owner_engine.connect() as conn:  # the text before went with the row
        kept = await conn.scalar(text("SELECT count(*) FROM about_answers WHERE topic = 'limits'"))
    assert kept == 1


async def test_withdrawing_the_consent_for_pain_scores_leaves_limits(
    signed_in_client: SignedInClient,
) -> None:
    ada = await signed_in_client("ada@example.org")
    await ada.post(CONSENT)
    await ada.post("/api/v1/me/consent/health")
    limits = await write(ada, "limits", WRIST)

    await ada.delete("/api/v1/me/consent/health")

    assert await about(ada) == {"answers": [limits], "limits_consent": True}


async def test_the_log_knows_the_consent_and_no_more(
    signed_in_client: SignedInClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="gymtracker")
    ada = await signed_in_client("ada@example.org")
    refused = {"topic": "limits", "text": WRIST, "version": None}
    await ada.put(ABOUT, json=refused)
    await ada.post(CONSENT)
    await ada.post(CONSENT)  # given already: no second line
    saved = await write(ada, "limits", WRIST)
    await ada.put(ABOUT, json={**refused, "text": "Both wrists."})  # a clash
    await write(ada, "limits", "Both wrists.", saved["version"])
    await clear(ada, "limits")
    await ada.delete(CONSENT)

    async with system_db() as db:
        lines = (await db.execute(select(AuditLog.action, AuditLog.target, AuditLog.meta))).all()
    assert sorted(tuple(line) for line in lines if line.action != "sign_in") == [
        ("consent_given", "limits", None),
        ("consent_withdrawn", "limits", None),
    ]
    assert "wrist" not in caplog.text and "limits" not in caplog.text


async def test_no_address_names_an_answer(app: FastAPI) -> None:
    """The web server logs the path and status of every request: they must not tell that somebody
    has, or tried to write, an answer about pain."""
    paths = app.openapi()["paths"]

    assert sorted(path for path in paths if path.startswith(ABOUT)) == [
        ABOUT,
        CONSENT,
        f"{ABOUT}/put-back",
        f"{ABOUT}/seen",
    ]
    assert [path for path in paths if "limits" in path] == []


# --- With agents switched off ---------------------------------------------------------------


async def test_with_agents_off_only_taking_away_and_the_export_work(
    settings: Settings, clock: FakeClock, signed_in_client: SignedInClient
) -> None:
    ada = await signed_in_client("ada@example.org")
    await ada.post(CONSENT)
    goal = await write(ada, "goal", "Get stronger.")
    await write(ada, "limits", WRIST)
    off = create_app(
        settings.model_copy(update={"agents_enabled": False}),
        now=clock,
        maintenance_interval_s=None,
    )
    transport = httpx2.ASGITransport(app=off, client=("203.0.113.9", 50000))
    async with httpx2.AsyncClient(
        transport=transport,
        base_url="https://testserver",
        cookies=ada.cookies,
        headers={"X-CSRF-Token": ada.headers["X-CSRF-Token"]},
    ) as http:
        version = goal["version"]
        for method, path, body in [
            ("GET", ABOUT, None),
            ("PUT", ABOUT, {"topic": "goal", "text": "Run.", "version": version}),
            ("POST", f"{ABOUT}/put-back", {"topic": "goal", "version": version}),
            ("POST", f"{ABOUT}/seen", {"versions": [version]}),
            ("POST", CONSENT, None),
        ]:
            response = await http.request(method, path, json=body)
            assert code(response) == (404, "not_found"), (method, path)

        export = (await http.post("/api/v1/me/export")).json()
        assert [a["topic"] for a in export["about_you"]] == ["goal", "limits"]
        assert await consent_is_on(http)  # for the row in Settings that turns it off
        assert (await http.delete(CONSENT)).status_code == 204
        assert not await consent_is_on(http)
        cleared = await http.request("DELETE", ABOUT, json={"topic": "goal", "version": version})
        assert cleared.status_code == 204

    assert await about(ada) == {"answers": [], "limits_consent": False}


# --- Export, account and the table itself ---------------------------------------------------


async def test_the_export_has_the_answers_and_the_consent(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    await write(ben, "goal", "Something of Ben's.")
    await ada.post(CONSENT)
    mine = await write(ada, "goal", "Get stronger.")
    await agent_writes(ada, clock, "goal", "Ten pull-ups.", mine["version"])

    export = (await ada.post("/api/v1/me/export")).json()

    on_the_page = (await about(ada))["answers"]
    assert [Answer(**a) for a in export["about_you"]] == [Answer(**a) for a in on_the_page]
    assert export["about_you"][0]["before"]["text"] == "Get stronger."
    assert export["user"]["limits_consent_at"] is not None
    assert export["user"]["health_consent_at"] is None


async def test_the_answers_go_with_the_account(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    ada = await signed_in_client("ada@example.org")
    await write(ada, "goal", "Get stronger.")

    await ada.request("DELETE", "/api/v1/me", json={"confirm_email": "ada@example.org"})

    async with owner_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM about_answers")) == 0


async def test_the_database_keeps_each_to_their_own_answers(
    signed_in_client: SignedInClient,
) -> None:
    """Without any help of the application: another user, and nobody at all."""
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    await write(ada, "goal", "Get stronger.")
    ada_id, ben_id = await user_id(ada), await user_id(ben)
    count = text("SELECT count(*) FROM about_answers")

    async with system_db() as db:
        assert await db.scalar(count) == 0
    async with user_db(ben_id) as db:
        assert await db.scalar(count) == 0
        await db.execute(text("UPDATE about_answers SET text = 'Taken over'"))
        await db.execute(text("DELETE FROM about_answers"))
    with pytest.raises(DBAPIError, match="row-level security"):
        async with user_db(ben_id) as db:
            await db.execute(
                text(
                    "INSERT INTO about_answers (user_id, topic, text, written_by, written_at) "
                    "VALUES (:ada, 'days', 'Taken over', 'you', now())"
                ),
                {"ada": ada_id},
            )

    assert [a["text"] for a in (await about(ada))["answers"]] == ["Get stronger."]
