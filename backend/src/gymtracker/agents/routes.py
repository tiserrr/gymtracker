"""The Agents page. Mounted only while `agents_enabled` is on.

A connection has no row-level security, because an agent's token is looked up before the person is
known. So every query here names the person.
"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import AfterValidator, BaseModel
from sqlalchemy import select

from gymtracker.agents.activity import ActivityPage, activity_page, decode_place
from gymtracker.auth.deps import CurrentUserDep, DbDep, NowDep, SettingsDep
from gymtracker.errors import ApiError
from gymtracker.oauth.grants import disconnect, reduce_permissions, signed_in
from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.oauth.scopes import Scope

router = APIRouter(prefix="/agents", tags=["agents"])


class Connection(BaseModel):
    id: UUID
    name: str | None  # what the agent calls itself, so never a proof
    host: str | None  # the site that vouches for it; null if none does
    scopes: list[Scope]
    connected_at: datetime
    last_used_at: datetime | None
    signed_in: bool  # False: it signed itself out or stayed away too long, and has to ask again


class Connections(BaseModel):
    address: str  # what the person gives an agent to connect it
    connections: list[Connection]  # the oldest first


@router.get("/connections")
async def list_connections(
    current: CurrentUserDep, db: DbDep, settings: SettingsDep, at: NowDep
) -> Connections:
    query = (
        select(AgentConnection, OAuthClient)
        .join(OAuthClient, OAuthClient.id == AgentConnection.oauth_client_id)
        .where(AgentConnection.user_id == current.id, AgentConnection.revoked_at.is_(None))
        .order_by(AgentConnection.created_at, AgentConnection.id)
    )
    rows = (await db.execute(query)).all()
    with_a_way_in = await signed_in(db, [connection.id for connection, _ in rows], at)
    return Connections(
        address=settings.mcp_resource_url,
        connections=[
            Connection(
                id=connection.id,
                name=client.name,
                host=client.host,
                scopes=[Scope(scope) for scope in connection.scopes],
                connected_at=connection.created_at,
                last_used_at=connection.last_used_at,
                signed_in=connection.id in with_a_way_in,
            )
            for connection, client in rows
        ],
    )


class Permissions(BaseModel):
    scopes: list[Scope]


@router.patch("/connections/{connection_id}")
async def change_permissions(
    connection_id: UUID, body: Permissions, current: CurrentUserDep, db: DbDep
) -> Permissions:
    """Takes away every permission that is not in `scopes`, and gives none. The answer is what is
    left."""
    connection = await reduce_permissions(db, current.id, connection_id, body.scopes)
    return Permissions(scopes=[Scope(scope) for scope in connection.scopes])


@router.delete("/connections/{connection_id}", status_code=204, response_class=Response)
async def end_connection(
    connection_id: UUID, current: CurrentUserDep, db: DbDep, at: NowDep
) -> None:
    await disconnect(db, current.id, connection_id, at)


def _place(value: str | None) -> str | None:
    """Refused here with 422, like any other wrong parameter."""
    if value is not None:
        decode_place(value)
    return value


@router.get("/activity")
async def read_activity(
    current: CurrentUserDep,
    db: DbDep,
    connection_id: UUID | None = None,
    before: Annotated[str | None, AfterValidator(_place)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> ActivityPage:
    """What the agents did, also those that are disconnected by now, or only one of them."""
    if connection_id is not None:
        own = select(AgentConnection.id).where(
            AgentConnection.id == connection_id, AgentConnection.user_id == current.id
        )
        if await db.scalar(own) is None:
            raise ApiError("connection_not_found", 404)
    place = decode_place(before) if before is not None else None
    return await activity_page(db, current.id, connection_id, place, limit)
