"""The page About you: `/api/v1/me/about`, and the consent for Pain and limits.

With agents switched off the page is not there: reading and writing answer 404. Taking away always
works: clearing an answer, withdrawing the consent, and the export. So does asking whether the
consent is on, which Settings needs to offer the withdrawal then.

Which answer a request is about is in its body, never in the address: the web server logs the path
and status of every request, and that there is an answer about pain is health data. So the consent's
address does not name it either, and a refusal for lack of it is a 409 like the others.
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.about import service
from gymtracker.about.service import About, Answer, AnswerIn, Topic
from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep, SettingsDep, forbid_demo
from gymtracker.errors import ApiError
from gymtracker.users.export import register_exporter

router = APIRouter(prefix="/me", tags=["me"])


async def _agents_on(settings: SettingsDep) -> None:
    if not settings.agents_enabled:
        raise ApiError("not_found", 404)


ONLY_WITH_AGENTS = Depends(_agents_on)


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ClearIn(_In):
    topic: Topic
    version: UUID  # of the answer on the screen


class PutBackIn(_In):
    topic: Topic
    version: UUID  # of the answer on the screen


class LimitsConsent(BaseModel):
    limits: bool  # nothing about whether anything is written there


class AnswersSeenIn(_In):
    versions: Annotated[list[UUID], Field(max_length=len(Topic))]


@router.get("/about", dependencies=[ONLY_WITH_AGENTS])
async def read_about(current: CurrentUserDep, db: DbDep) -> About:
    return await service.read_about(db, current.id)


@router.put("/about", dependencies=[ONLY_WITH_AGENTS])
async def write_answer(body: AnswerIn, current: CurrentUserDep, db: DbDep, at: NowDep) -> Answer:
    """409 `about_changed`, with the answer there is now, if it is not the version that was read."""
    return await service.save_own(db, current.id, body, at)


@router.delete("/about", status_code=204, response_class=Response)
async def clear_answer(body: ClearIn, current: CurrentUserDep, db: DbDep) -> None:
    """409 `about_changed`, with the answer there is now, if it is not the version on the screen."""
    await service.clear(db, current.id, body.topic, body.version)


@router.post("/about/put-back", dependencies=[ONLY_WITH_AGENTS])
async def put_back(body: PutBackIn, current: CurrentUserDep, db: DbDep, at: NowDep) -> Answer:
    return await service.put_back(db, current.id, body.topic, body.version, at)


@router.post(
    "/about/seen", status_code=204, response_class=Response, dependencies=[ONLY_WITH_AGENTS]
)
async def mark_seen(body: AnswersSeenIn, current: CurrentUserDep, db: DbDep, at: NowDep) -> None:
    await service.mark_seen(db, current.id, body.versions, at)


@router.get("/about/consent")
async def read_limits_consent(current: CurrentUserDep, db: DbDep) -> LimitsConsent:
    return LimitsConsent(limits=await service.limits_consent_is_on(db, current.id))


# A demo account is open to anyone who looks, so nothing about anybody's health goes in.
@router.post(
    "/about/consent",
    status_code=204,
    response_class=Response,
    dependencies=[ONLY_WITH_AGENTS, Depends(forbid_demo)],
)
async def give_limits_consent(current: CurrentUserDep, db: DbDep, at: NowDep) -> None:
    await service.give_limits_consent(db, current.id, at)


@router.delete("/about/consent", status_code=204, response_class=Response)
async def withdraw_limits_consent(current: CurrentUserDep, db: DbDep) -> None:
    await service.withdraw_limits_consent(db, current.id)


async def _export_answers(db: AsyncSession) -> list[dict[str, Any]]:
    return [answer.model_dump() for answer in await service.read_answers(db)]


register_exporter("about_you", _export_answers)
