"""`save_from_agent`: what the tool of stage 2d calls. Whole or not at all, never over something
newer, and never Pain and limits without the consent, also when it is withdrawn at that moment."""

import asyncio
from typing import Any
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock, MakeUser
from gymtracker.about.models import AboutAnswer
from gymtracker.about.service import (
    AboutChanged,
    AnswerIn,
    Saved,
    Topic,
    clear,
    give_limits_consent,
    mark_seen,
    read_about,
    save_from_agent,
    save_own,
    withdraw_limits_consent,
)
from gymtracker.audit.models import AuditLog
from gymtracker.db.engine import system_db, user_db
from gymtracker.errors import ApiError


@pytest.fixture
async def person(make_user: MakeUser) -> UUID:
    return (await make_user("ada@example.org")).id


def sent(topic: str, words: str, version: UUID | None = None) -> AnswerIn:
    return AnswerIn(topic=Topic(topic), text=words, version=version)


async def agent(
    person: UUID, clock: FakeClock, *answers: AnswerIn, name: str | None = "Claude"
) -> Saved:
    async with user_db(person) as db:
        return await save_from_agent(db, person, name, list(answers), clock())


async def own(person: UUID, clock: FakeClock, answer: AnswerIn) -> UUID:
    async with user_db(person) as db:
        return (await save_own(db, person, answer, clock())).version


async def give(person: UUID, clock: FakeClock) -> None:
    async with user_db(person) as db:
        await give_limits_consent(db, person, clock())


async def kept(person: UUID) -> dict[str, tuple[str, str | None]]:
    """Each answer with the text before it."""
    async with user_db(person) as db:
        answers = (await read_about(db, person)).answers
    return {a.topic: (a.text, a.before.text if a.before else None) for a in answers}


async def test_several_answers_at_once(person: UUID, clock: FakeClock) -> None:
    saved = await agent(person, clock, sent("days", "Three days."), sent("goal", "Get stronger."))

    assert saved.changed == [Topic.days, Topic.goal]
    assert saved.unchanged == saved.left_out == []
    assert [(a.topic, a.agent, a.seen) for a in saved.about.answers] == [
        ("goal", "Claude", False),
        ("days", "Claude", False),
    ]
    async with user_db(person) as db:
        assert await read_about(db, person) == saved.about  # the versions to go on with


async def test_one_that_is_not_the_newest_keeps_all_out(person: UUID, clock: FakeClock) -> None:
    old = await own(person, clock, sent("goal", "Get stronger."))
    await own(person, clock, sent("goal", "Ten pull-ups.", old))
    await own(person, clock, sent("place", "A full gym."))

    async with user_db(person) as db:  # goes on after the refusal, so nothing hangs on a rollback
        with pytest.raises(AboutChanged) as refused:
            await save_from_agent(
                db,
                person,
                "Claude",
                [sent("days", "Three."), sent("goal", "Run.", old), sent("place", "At home.")],
                clock(),
            )

    assert refused.value.topics == [Topic.goal, Topic.place]
    assert str(refused.value) == "about_changed"  # no word of an answer in the error
    assert await kept(person) == {"goal": ("Ten pull-ups.", None), "place": ("A full gym.", None)}


async def test_the_same_text_again_changes_nothing(person: UUID, clock: FakeClock) -> None:
    """Also with the version read before the first call, whose answer was lost."""
    mine = await own(person, clock, sent("goal", "Get stronger."))
    first = await agent(person, clock, sent("goal", "Ten pull-ups.", mine))
    clock.advance(minutes=1)

    again = await agent(person, clock, sent("goal", " Ten pull-ups. ", mine))

    assert (again.changed, again.unchanged) == ([], [Topic.goal])
    assert again.about == first.about


async def test_an_agent_never_pushes_out_the_persons_own_words(
    person: UUID, clock: FakeClock
) -> None:
    version = await own(person, clock, sent("goal", "Get stronger."))
    for words in ("Ten pull-ups.", "Twelve pull-ups.", "Run."):
        saved = await agent(person, clock, sent("goal", words, version))
        version = saved.about.answers[0].version

    assert await kept(person) == {"goal": ("Run.", "Get stronger.")}


async def test_of_agents_words_the_last_ones_are_kept(person: UUID, clock: FakeClock) -> None:
    version = None
    for words in ("One.", "Two.", "Three."):
        saved = await agent(person, clock, sent("goal", words, version))
        version = saved.about.answers[0].version

    assert await kept(person) == {"goal": ("Three.", "Two.")}


async def test_limits_are_left_out_while_they_are_off(person: UUID, clock: FakeClock) -> None:
    wrist = sent("limits", "A sore wrist.", uuid4())

    saved = await agent(person, clock, wrist, sent("goal", "Get stronger."))

    assert (saved.changed, saved.left_out) == ([Topic.goal], [Topic.limits])
    assert saved.about.limits_consent is False
    assert await kept(person) == {"goal": ("Get stronger.", None)}


async def test_limits_are_saved_once_they_are_on(person: UUID, clock: FakeClock) -> None:
    await give(person, clock)

    saved = await agent(person, clock, sent("limits", "A sore wrist."))

    assert (saved.changed, saved.left_out) == ([Topic.limits], [])


async def test_a_topic_sent_twice_is_refused(person: UUID, clock: FakeClock) -> None:
    with pytest.raises(ValueError, match="twice"):
        await agent(person, clock, sent("goal", "One."), sent("goal", "Two."))

    assert await kept(person) == {}


async def test_an_agent_without_a_name_is_still_an_agent(person: UUID, clock: FakeClock) -> None:
    [answer] = (await agent(person, clock, sent("goal", "One."), name=None)).about.answers

    assert (answer.written_by, answer.agent, answer.seen) == ("agent", None, False)


async def test_an_agent_that_calls_itself_you_is_not_the_person(
    person: UUID, clock: FakeClock
) -> None:
    saved = await agent(person, clock, sent("goal", "One."), name="you")
    version = saved.about.answers[0].version
    await agent(person, clock, sent("goal", "Two.", version))
    async with user_db(person) as db:
        [answer] = (await read_about(db, person)).answers
    await agent(person, clock, sent("goal", "Three.", answer.version))

    assert await kept(person) == {"goal": ("Three.", "Two.")}  # not kept as the person's


@pytest.mark.parametrize("words", ["  ", "\u200b", "...", "wrist " * 100])
async def test_a_refused_answer_is_not_quoted_in_the_error(words: str) -> None:
    with pytest.raises(ValidationError) as refused:
        sent("limits", words)

    assert "wrist" not in str(refused.value) and "input_value" not in str(refused.value)


async def test_an_account_deleted_meanwhile_is_signed_out(clock: FakeClock) -> None:
    """The request was let in just before the account was deleted."""
    gone = uuid4()

    for write in (own(gone, clock, sent("goal", "One.")), give(gone, clock)):
        with pytest.raises(ApiError) as refused:
            await write
        assert (refused.value.code, refused.value.status) == ("not_signed_in", 401)


async def test_the_service_writes_no_audit_line_for_an_answer(
    person: UUID, clock: FakeClock
) -> None:
    await agent(person, clock, sent("goal", "Get stronger."))

    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(AuditLog)) == 0


# --- At the same moment ---------------------------------------------------------------------


async def waits(owner_engine: AsyncEngine) -> None:
    """Until some connection waits for a lock."""
    waiting = text(
        "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
        "AND datname = current_database()"
    )
    for _ in range(100):
        async with owner_engine.connect() as conn:
            if await conn.scalar(waiting):
                return
        await asyncio.sleep(0.02)
    pytest.fail("nothing waited for the lock")


@pytest.mark.parametrize("who", ["agent", "person"])
async def test_nothing_about_limits_slips_in_after_a_withdrawal(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine, who: str
) -> None:
    await give(person, clock)
    wrist = sent("limits", "A sore wrist.")

    async def writes() -> Any:
        return await (agent if who == "agent" else own)(person, clock, wrist)

    async with user_db(person) as db:
        await withdraw_limits_consent(db, person)
        task = asyncio.ensure_future(writes())
        await waits(owner_engine)
    result: Any
    [result] = await asyncio.gather(task, return_exceptions=True)

    if who == "agent":
        assert result.left_out == [Topic.limits]
    else:
        assert getattr(result, "code", None) == "limits_consent_required"
    assert await kept(person) == {}


async def test_a_withdrawal_waits_for_an_answer_being_written(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    await give(person, clock)

    async def withdraws() -> None:
        async with user_db(person) as db:
            await withdraw_limits_consent(db, person)

    async with user_db(person) as db:
        await save_from_agent(db, person, "Claude", [sent("limits", "A sore wrist.")], clock())
        task = asyncio.ensure_future(withdraws())
        await waits(owner_engine)
    await task

    async with owner_engine.connect() as conn:
        assert await conn.scalar(select(func.count()).select_from(AboutAnswer)) == 0
    assert await kept(person) == {}


async def test_two_agents_at_once_do_not_overwrite_each_other(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    """Both read that there is no answer yet. The second is told of the first."""
    async with user_db(person) as db:
        await save_from_agent(db, person, "Claude", [sent("goal", "One.")], clock())
        task = asyncio.ensure_future(agent(person, clock, sent("goal", "Two."), name="Other"))
        await waits(owner_engine)
    [result] = await asyncio.gather(task, return_exceptions=True)

    assert isinstance(result, AboutChanged)
    assert await kept(person) == {"goal": ("One.", None)}


async def test_an_answer_cleared_at_the_same_moment_stays_cleared(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    version = await own(person, clock, sent("goal", "Get stronger."))

    async with user_db(person) as db:
        await clear(db, person, Topic.goal, version)
        task = asyncio.ensure_future(agent(person, clock, sent("goal", "Run.", version)))
        await waits(owner_engine)
    [result] = await asyncio.gather(task, return_exceptions=True)

    assert isinstance(result, AboutChanged)
    assert await kept(person) == {}


async def test_clear_waits_for_an_agent_that_is_writing(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    """Without the lock it would read the old version and delete what the agent is writing."""
    shown = await own(person, clock, sent("goal", "Get stronger."))

    async def clears() -> None:
        async with user_db(person) as db:
            await clear(db, person, Topic.goal, shown)

    async with user_db(person) as db:
        await save_from_agent(db, person, "Claude", [sent("goal", "Run.", shown)], clock())
        task = asyncio.ensure_future(clears())
        await waits(owner_engine)
    [result] = await asyncio.gather(task, return_exceptions=True)

    assert isinstance(result, AboutChanged)
    assert await kept(person) == {"goal": ("Run.", "Get stronger.")}


async def test_looking_waits_for_an_agent_that_is_writing(
    person: UUID, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    """Both touch several rows. Without waiting at the door they could block each other."""
    first = await agent(person, clock, sent("goal", "One."), sent("days", "Three."))
    goal, days = first.about.answers

    async def looks() -> None:
        async with user_db(person) as db:
            await mark_seen(db, person, [goal.version, days.version], clock())

    async with user_db(person) as db:
        # Nothing is written yet: only the lock can hold the other one up.
        await save_from_agent(db, person, "Claude", [sent("goal", "One.")], clock())
        task = asyncio.ensure_future(looks())
        await waits(owner_engine)
        await save_from_agent(db, person, "Claude", [sent("goal", "Two.", goal.version)], clock())
    await task

    async with user_db(person) as db:
        now = (await read_about(db, person)).answers
    assert [(a.text, a.seen) for a in now] == [("Two.", False), ("Three.", True)]
