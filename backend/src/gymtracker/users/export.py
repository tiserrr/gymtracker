"""`POST /api/v1/me/export`: everything the app holds about the caller, as one JSON download.

A `POST`, although it changes no data of theirs: it writes to the security log, and so another
site's link cannot start it (`auth/csrf.py`).

Modules that own user data (plans, sessions, custom exercises) register an exporter, so this
file does not need to know their tables.
"""

from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import APIRouter, Depends, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.deps import CurrentUserDep, NowDep, forbid_demo
from gymtracker.auth.routes import SettingsOut
from gymtracker.db.engine import user_db
from gymtracker.users.models import User, UserSettings

router = APIRouter(prefix="/me", tags=["me"])

Exporter = Callable[[AsyncSession], Awaitable[list[dict[str, Any]]]]
_exporters: dict[str, Exporter] = {}

# Always present in the export, empty until the module that owns them registers an exporter.
DEFAULT_SECTIONS = ("custom_exercises", "plans", "sessions")


# Sections of the export that are not exporter output; an exporter may not overwrite them.
RESERVED_NAMES = frozenset({"user", "settings", "exported_at"})


def register_exporter(name: str, exporter: Exporter) -> None:
    """Add a section to the export. The exporter gets the caller's transaction, so row-level
    security limits it to their rows."""
    if name in RESERVED_NAMES:
        raise ValueError(f"{name!r} is a reserved export section")
    _exporters[name] = exporter


@router.post("/export", dependencies=[Depends(forbid_demo)])
async def export_my_data(current: CurrentUserDep, at: NowDep) -> Response:
    async with user_db(current.id) as session:
        user = await session.get_one(User, current.id)
        settings = await session.scalar(select(UserSettings))
        if settings is None:
            raise RuntimeError("user has no settings row")  # create_user always inserts one
        sections: dict[str, list[dict[str, Any]]] = {name: [] for name in DEFAULT_SECTIONS}
        for name, exporter in _exporters.items():
            sections[name] = await exporter(session)
        await record(session, AuditAction.data_exported, actor=current.id)
        body: dict[str, Any] = {
            "exported_at": at,
            "user": {
                "id": user.id,
                "email": user.email,
                "created_at": user.created_at,
                "terms_accepted_at": user.terms_accepted_at,
                "health_consent_at": user.health_consent_at,
                "limits_consent_at": user.limits_consent_at,
            },
            "settings": SettingsOut.model_validate(settings),
            **sections,
        }
    return _download(body)


def _download(body: dict[str, Any]) -> JSONResponse:
    return JSONResponse(
        jsonable_encoder(body),
        headers={"Content-Disposition": 'attachment; filename="gymtracker-export.json"'},
    )
