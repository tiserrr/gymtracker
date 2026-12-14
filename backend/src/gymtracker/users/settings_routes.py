"""Settings and terms: `/api/v1/me/settings` and `/api/v1/me/terms`."""

from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select

from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep
from gymtracker.auth.routes import SettingsOut
from gymtracker.db.engine import user_db
from gymtracker.users.models import User, UserSettings

router = APIRouter(prefix="/me", tags=["me"])

# Weight steps are stored in kg whatever unit is displayed.
Increment = Annotated[float, Field(ge=0.25, le=20)]


class Increments(BaseModel):
    """Smallest weight step per equipment type, in kg. All six are required, so an update never
    silently resets one it left out. The defaults live in the database."""

    model_config = ConfigDict(extra="forbid")

    barbell: Increment
    dumbbell: Increment
    machine: Increment
    cable: Increment
    kettlebell: Increment
    other: Increment


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    units: Literal["kg", "lb"]
    timezone: str
    locale: Literal["en"]
    increments: Increments
    default_seconds_per_rep: Annotated[float, Field(ge=1, le=10)]
    default_setup_s: Annotated[int, Field(ge=0, le=600)]

    @field_validator("timezone")
    @classmethod
    def _known_timezone(cls, name: str) -> str:
        """Only names in the IANA database, because "today" is computed from this setting."""
        try:
            ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError, OSError) as error:
            raise ValueError("unknown time zone") from error
        return name


@router.get("/settings")
async def get_settings(session: DbDep) -> SettingsOut:
    # Row-level security leaves only the caller's own row.
    row = await session.scalar(select(UserSettings))
    if row is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    return SettingsOut.model_validate(row)


@router.put("/settings")
async def put_settings(body: SettingsIn, current: CurrentUserDep) -> SettingsOut:
    # An explicit transaction, so the change is committed before the response is sent.
    async with user_db(current.id) as session:
        row = await session.scalar(select(UserSettings))
        if row is None:
            raise RuntimeError("user has no settings row")
        row.units = body.units
        row.timezone = body.timezone
        row.locale = body.locale
        row.increments = body.increments.model_dump()
        # Via str so 2.5 is stored as 2.50, not as the binary float's long tail.
        row.default_seconds_per_rep = Decimal(str(body.default_seconds_per_rep))
        row.default_setup_s = body.default_setup_s
        await session.flush()
        return SettingsOut.model_validate(row)


@router.post("/terms", status_code=204, response_class=Response)
async def accept_terms(current: CurrentUserDep, at: NowDep) -> Response:
    """Record the first acceptance; accepting again keeps the original time."""
    async with user_db(current.id) as session:
        user = await session.get_one(User, current.id)
        if user.terms_accepted_at is None:
            user.terms_accepted_at = at
    return Response(status_code=204)
