"""The coach's tools: how to get to know a person before planning, and where to keep what they said.

`get_coaching_guide` gives a text of ours (`coaching_guide.md`, word for word that of the design).
`update_about_you` writes answers to the About you page, through the service the page uses. What is
decided here:

- It takes no `reason`: the text speaks for itself.
- Every answer names the version that was read, so nothing newer is overwritten. That also makes a
  call that is sent twice harmless, but for one case we accept: if the person cleared a first answer
  in between, the old call would write it again. All answers are saved, or none.
- Pain and limits is health data. While the person has it off it is left out, and the answer says
  so. That there is such an answer is health data too: which one a call was about is told to the
  agent only, never to a log, the activity or the audit log.
"""

from pathlib import Path
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from mcp.server import MCPServer
from mcp_types import ToolAnnotations
from pydantic import BaseModel, ConfigDict, Field, WithJsonSchema

from gymtracker.about.service import (
    LONGEST_ANSWER,
    AboutChanged,
    AnswerIn,
    Topic,
    save_from_agent,
)
from gymtracker.audit.service import AuditAction, record, times_today
from gymtracker.mcp_server.calls import tool_call
from gymtracker.mcp_server.results import tool_error
from gymtracker.mcp_server.sent import Text, Words, inlined
from gymtracker.mcp_server.tools_read import AboutYou, about_you, id_of, settings_of
from gymtracker.oauth.scopes import Scope

GUIDE = (Path(__file__).parent / "coaching_guide.md").read_text("utf-8")
NO_VERSION = "none"
MOST_SAVES_A_DAY = 50  # for one person, over all their agents: each stays in the security log


# --- The guide ------------------------------------------------------------------------------


class CoachingGuide(BaseModel):
    guide: str


async def get_coaching_guide() -> CoachingGuide:
    """How to coach this person: what to find out before a plan, how to begin with somebody who
    already trains here, and when to stop and send them to a doctor. Read it after get_profile and
    before you talk about their training, a goal or a plan. Once in a conversation is enough.
    """
    async with tool_call("get_coaching_guide", Scope.HISTORY_READ):
        return CoachingGuide(guide=GUIDE)


# --- About you ------------------------------------------------------------------------------


class AnswerToSave(BaseModel):
    # The text may be about health, so an error must not quote it.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    topic: Topic = Field(
        description="goal; experience; days: which days and how long; place: where they train and "
        "what is there; likes: likes and dislikes; limits: pain and limits. Anything about "
        "health goes into limits and into no other answer."
    )
    text: Annotated[
        Words,
        Field(
            min_length=1,
            max_length=LONGEST_ANSWER,
            description="Plain sentences the person agreed to. It takes the place of the whole "
            "answer, so repeat what still holds.",
        ),
    ]
    version: Annotated[
        Text,
        Field(
            max_length=64,
            description="The `version` of this answer as you read it in about_you, or "
            f'"{NO_VERSION}" when there was none.',
        ),
    ]


_ANSWER_SCHEMA = AnswerToSave.model_json_schema()
Answers = Annotated[
    list[AnswerToSave],
    WithJsonSchema(
        inlined({"type": "array", "items": _ANSWER_SCHEMA, "$defs": _ANSWER_SCHEMA["$defs"]})
    ),
    Field(
        min_length=1,
        max_length=len(Topic),
        description="One for each topic that is new or different. All of them are saved, or none.",
    ),
]


def _nothing(value: object) -> bool:
    return not value


class AboutSaved(BaseModel):
    saved: list[Topic]
    unchanged: list[Topic] = Field(
        default=[], exclude_if=_nothing, description="These said the same already."
    )
    not_saved: list[Topic] = Field(
        default=[], exclude_if=_nothing, description="Left out. `next` says why."
    )
    about_you: AboutYou
    next: str | None = Field(default=None, exclude_if=_nothing)


_LIMITS_ARE_OFF = (
    "Pain and limits is off, so that answer was not saved. Tell the person. You may use it in this "
    "conversation. Only they can turn it on, in the app under Settings, About you. Do not put it "
    "into another answer or a plan."
)


def _to_save(sent: list[AnswerToSave]) -> list[AnswerIn]:
    if len({answer.topic for answer in sent}) < len(sent):
        raise tool_error(
            "answer_twice", "Send one answer for each topic. Nothing was saved. Put them together."
        )
    answers = []
    for answer in sent:
        version = id_of(answer.version)
        if version is None and answer.version != NO_VERSION:
            raise tool_error(
                "invalid_version",
                "A version is the one get_profile gives with the answer in about_you, or "
                f'"{NO_VERSION}" when there is no answer yet. Nothing was saved.',
            )
        answers.append(AnswerIn(topic=answer.topic, text=answer.text, version=version))
    return answers


async def update_about_you(answers: Answers) -> AboutSaved:
    """Save what the person told you about themselves to their About you page, so that nobody has to
    ask again. First say back what you understood, and get a clear yes to saving it. For `limits`,
    show the exact words, also when they asked you to save it: "please save it" is no yes to words
    they have not seen.

    They see on the page what you wrote. They can change it, clear it, or put back what was there
    before. You cannot clear an answer. Write only what they said, and nothing about anybody else.
    """
    async with tool_call("update_about_you", Scope.PLANS_WRITE) as call:
        wanted = _to_save(answers)
        try:
            done = await save_from_agent(
                call.db, call.grant.user_id, call.grant.client_name, wanted, call.at
            )
        except AboutChanged as refusal:
            raise tool_error(
                "about_changed",
                f"Changed or cleared since you read them: {', '.join(refusal.topics)}. Nothing "
                "was saved. Read get_profile again, and ask the person if the two do not agree.",
            ) from None
        if done.changed:
            # The person's row is locked by now, so the count stays true until this one is in.
            action, person = AuditAction.agent_about_change, call.grant.user_id
            if await times_today(call.db, action, person) >= MOST_SAVES_A_DAY:
                raise tool_error(
                    "too_many_changes",
                    f"Agents have written to About you {MOST_SAVES_A_DAY} times in 24 hours, which "
                    "is the most there can be. Nothing was saved. The person can still write there "
                    "in the app.",
                )
            await record(
                call.db,
                action,
                actor=person,
                target=str(call.grant.connection_id),
            )
        zone = ZoneInfo((await settings_of(call.db)).timezone)
        return AboutSaved(
            saved=done.changed,
            unchanged=done.unchanged,
            not_saved=done.left_out,
            about_you=about_you(done.about, zone),
            next=_LIMITS_ARE_OFF if done.left_out else None,
        )


def add_about_tools(server: MCPServer[Any]) -> None:
    server.tool(annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False))(
        get_coaching_guide
    )
    server.tool(
        annotations=ToolAnnotations(
            read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
        )
    )(update_about_you)
