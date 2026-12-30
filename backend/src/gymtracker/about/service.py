"""About you: what the person's agents know about them, and the consent for Pain and limits.

Who may do what:

* The person writes, clears and puts back. What they write themselves settles an answer, so the
  text before it goes.
* An agent only writes. The text it replaces is kept for "Put back", one step. If it replaces its
  own or another agent's words, the person's own from before stay the ones to put back.

Every change first locks the person's row (`_lock`). So changes of one person come one after the
other: two agents cannot both write over the version they read, and nothing about limits can slip
in after a withdrawal has deleted them.

Nothing here is logged or audited but the consent: that there is an answer about pain is health
data too.
"""

import re
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Literal, Self
from uuid import UUID, uuid4

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.about.models import AboutAnswer
from gymtracker.audit.service import AuditAction, record
from gymtracker.errors import ApiError
from gymtracker.users.models import User

LONGEST_ANSWER = 500


class Topic(StrEnum):
    """In the order of the page."""

    goal = "goal"
    experience = "experience"
    days = "days"
    place = "place"
    likes = "likes"
    limits = "limits"  # health data: only with its own consent


_ORDER = list(Topic)


def _storable(value: str) -> str:
    if "\x00" in value:  # PostgreSQL cannot keep it
        raise ValueError("must not contain a NUL character")
    if not re.search(r"\w", value):  # an answer that looks empty would hide the one before
        raise ValueError("needs words")
    return value


AnswerText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=LONGEST_ANSWER),
    AfterValidator(_storable),
]


class AnswerIn(BaseModel):
    # The text may be about health, so an error must not quote it.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    topic: Topic
    text: AnswerText
    version: UUID | None  # the one that was read; None: there was no answer


class Before(BaseModel):
    """The answer an agent replaced."""

    text: str
    written_by: Literal["you", "agent"]
    agent: str | None
    written_at: datetime


class Answer(BaseModel):
    topic: Topic
    text: str
    version: UUID
    written_by: Literal["you", "agent"]
    agent: str | None  # what it calls itself, so never a proof; null also if it gave no name
    written_at: datetime
    seen: bool  # False: "New", an agent wrote it and the person has not looked yet
    before: Before | None  # what "Put back" returns

    @classmethod
    def of(cls, row: AboutAnswer) -> Self:
        before = None
        if row.before_text is not None:
            before = {
                "text": row.before_text,
                "written_by": row.before_written_by,
                "agent": row.before_agent,
                "written_at": row.before_written_at,
            }
        return cls.model_validate(
            {
                "topic": row.topic,
                "text": row.text,
                "version": row.version,
                "written_by": row.written_by,
                "agent": row.agent,
                "written_at": row.written_at,
                "seen": row.seen_at is not None,
                "before": before,
            }
        )


class About(BaseModel):
    answers: list[Answer]  # those there are, in the order of the page
    limits_consent: bool


class Saved(BaseModel):
    """What became of each answer an agent sent, and how everything is now."""

    changed: list[Topic]
    unchanged: list[Topic]  # it says that already
    left_out: list[Topic]  # Pain and limits, which are off
    about: About


class AboutChanged(ApiError):
    """Somebody wrote or cleared these since they were read. Nothing was saved."""

    def __init__(self, topics: list[Topic], detail: dict[str, Any] | None = None) -> None:
        super().__init__("about_changed", 409, detail)
        self.topics = topics


async def _lock(db: AsyncSession, user_id: UUID) -> bool:
    """Lock the person's row until the transaction ends; whether limits may be kept.

    `key_share`: rows that only point at the person can still be added meanwhile.
    """
    query = select(User.limits_consent_at).where(User.id == user_id)
    found = (await db.execute(query.with_for_update(key_share=True))).one_or_none()
    if found is None:  # the account was deleted after this request was let in
        raise ApiError("not_signed_in", 401)
    return found.limits_consent_at is not None


async def _rows(db: AsyncSession) -> dict[Topic, AboutAnswer]:
    """Row-level security leaves only the person's own. Read again, never from memory."""
    rows = await db.scalars(select(AboutAnswer).execution_options(populate_existing=True))
    return {Topic(row.topic): row for row in rows}


def _in_order(rows: dict[Topic, AboutAnswer]) -> list[Answer]:
    return [Answer.of(rows[topic]) for topic in _ORDER if topic in rows]


async def read_answers(db: AsyncSession) -> list[Answer]:
    return _in_order(await _rows(db))


async def limits_consent_is_on(db: AsyncSession, user_id: UUID) -> bool:
    given_at = await db.scalar(select(User.limits_consent_at).where(User.id == user_id))
    return given_at is not None


async def read_about(db: AsyncSession, user_id: UUID) -> About:
    consent = await limits_consent_is_on(db, user_id)
    return About(answers=await read_answers(db), limits_consent=consent)


def _version(row: AboutAnswer | None) -> UUID | None:
    return row.version if row is not None else None


def _clash(topic: Topic, row: AboutAnswer | None) -> AboutChanged:
    """For the page, with the answer there is now, so that it can show both."""
    current = Answer.of(row).model_dump(mode="json") if row is not None else None
    return AboutChanged([topic], {"current": current})


# --- The person ------------------------------------------------------------------------------


async def save_own(db: AsyncSession, user_id: UUID, sent: AnswerIn, at: datetime) -> Answer:
    """What the person wrote on the page. The same text again changes nothing."""
    may_keep_limits = await _lock(db, user_id)
    if sent.topic is Topic.limits and not may_keep_limits:
        raise ApiError("limits_consent_required", 409)
    row = (await _rows(db)).get(sent.topic)
    if row is not None and row.text == sent.text:
        return Answer.of(row)
    if _version(row) != sent.version:
        raise _clash(sent.topic, row)
    if row is None:
        row = AboutAnswer(user_id=user_id, topic=sent.topic.value)
        db.add(row)
    _write(row, sent.text, "you", None, at)
    row.seen_at = at
    _forget_before(row)
    await db.flush()
    return Answer.of(row)


async def clear(db: AsyncSession, user_id: UUID, topic: Topic, version: UUID) -> None:
    """Delete the answer and the one before it, if it is still the one with this version.

    Nothing newer than what the person had on the screen is deleted: that raises `AboutChanged`.
    With no answer there, there is nothing to do.
    """
    await _lock(db, user_id)
    row = (await _rows(db)).get(topic)
    if row is None:
        return
    if row.version != version:
        raise _clash(topic, row)
    await db.delete(row)
    await db.flush()


async def put_back(
    db: AsyncSession, user_id: UUID, topic: Topic, version: UUID, at: datetime
) -> Answer:
    """Return the text an agent replaced, with its writer and its date."""
    await _lock(db, user_id)
    row = (await _rows(db)).get(topic)
    if row is None or row.version != version:
        raise _clash(topic, row)
    if row.before_text is None or row.before_written_by is None or row.before_written_at is None:
        raise ApiError("nothing_to_put_back", 409)
    _write(row, row.before_text, row.before_written_by, row.before_agent, row.before_written_at)
    row.seen_at = at
    _forget_before(row)
    await db.flush()
    return Answer.of(row)


async def mark_seen(db: AsyncSession, user_id: UUID, versions: list[UUID], at: datetime) -> None:
    """Only what was on the screen: an agent may have written something newer meanwhile."""
    await _lock(db, user_id)
    await db.execute(
        update(AboutAnswer)
        .where(AboutAnswer.version.in_(versions), AboutAnswer.seen_at.is_(None))
        .values(seen_at=at)
    )


async def give_limits_consent(db: AsyncSession, user_id: UUID, at: datetime) -> None:
    if await _lock(db, user_id):
        return
    await db.execute(update(User).where(User.id == user_id).values(limits_consent_at=at))
    await record(db, AuditAction.consent_given, actor=user_id, target="limits")


async def withdraw_limits_consent(db: AsyncSession, user_id: UUID) -> None:
    """Delete Pain and limits, with the text before. The consent to pain scores stays as it is."""
    given = await _lock(db, user_id)
    # Also if the consent was off already: deleting again does no harm.
    await db.execute(delete(AboutAnswer).where(AboutAnswer.topic == Topic.limits.value))
    if given:
        await db.execute(update(User).where(User.id == user_id).values(limits_consent_at=None))
        await record(db, AuditAction.consent_withdrawn, actor=user_id, target="limits")


# --- An agent --------------------------------------------------------------------------------


async def save_from_agent(
    db: AsyncSession, user_id: UUID, agent: str | None, sent: list[AnswerIn], at: datetime
) -> Saved:
    """Save all of these, or none of them.

    `agent` is what it calls itself. Limits are left out, and named in the result, while the person
    has not turned them on. A text that is there already is no clash, whatever version was sent:
    the agent may be sending again because the answer to its first call was lost. Raises
    `AboutChanged` with every topic that has changed since it was read.
    """
    if len({answer.topic for answer in sent}) != len(sent):
        raise ValueError("a topic was sent twice")
    may_keep_limits = await _lock(db, user_id)
    rows = await _rows(db)

    left_out = [a.topic for a in sent if a.topic is Topic.limits and not may_keep_limits]
    kept = [a for a in sent if a.topic not in left_out]
    unchanged = [a.topic for a in kept if a.topic in rows and rows[a.topic].text == a.text]
    to_write = [a for a in kept if a.topic not in unchanged]
    stale = [a.topic for a in to_write if _version(rows.get(a.topic)) != a.version]
    if stale:  # before anything is written, so nothing hangs on the caller rolling back
        raise AboutChanged(stale)

    for answer in to_write:
        row = rows.get(answer.topic)
        if row is None:
            row = rows[answer.topic] = AboutAnswer(user_id=user_id, topic=answer.topic.value)
            db.add(row)
        elif not (row.written_by == "agent" and row.before_written_by == "you"):
            _keep_as_before(row)
        _write(row, answer.text, "agent", agent, at)
        row.seen_at = None
    await db.flush()
    return Saved(
        changed=[a.topic for a in to_write],
        unchanged=unchanged,
        left_out=left_out,
        about=About(answers=_in_order(rows), limits_consent=may_keep_limits),
    )


# --- One row ---------------------------------------------------------------------------------


def _write(row: AboutAnswer, text: str, by: str, agent: str | None, at: datetime) -> None:
    row.text = text
    row.version = uuid4()
    row.written_by = by
    row.agent = agent
    row.written_at = at


def _keep_as_before(row: AboutAnswer) -> None:
    row.before_text = row.text
    row.before_written_by = row.written_by
    row.before_agent = row.agent
    row.before_written_at = row.written_at


def _forget_before(row: AboutAnswer) -> None:
    row.before_text = None
    row.before_written_by = None
    row.before_agent = None
    row.before_written_at = None
