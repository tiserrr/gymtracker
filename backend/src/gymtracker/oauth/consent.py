"""An agent asks to be let in, and the person answers.

A request is a row with a random id. The agent's side makes it (`/authorize`), and the id takes
the person's browser through signing in to the Connect page. The first signed-in person to open
it owns it, and it can be answered once.
"""

from collections.abc import Sequence
from datetime import datetime, timedelta
from uuid import UUID

from mcp.server.auth.provider import AuthorizationParams
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.audit.service import AuditAction, record
from gymtracker.auth.tokens import new_token
from gymtracker.errors import ApiError
from gymtracker.oauth.models import AgentConnection, OAuthClient, OAuthCode, OAuthRequest

REQUEST_LIFETIME = timedelta(minutes=30)  # time for an emailed sign-in link
CODE_LIFETIME = timedelta(seconds=60)


async def add_request(
    db: AsyncSession, client_id: str, params: AuthorizationParams, resource: str, at: datetime
) -> UUID:
    client = await db.scalars(select(OAuthClient.id).where(OAuthClient.client_id == client_id))
    request = OAuthRequest(
        oauth_client_id=client.one(),
        redirect_uri=str(params.redirect_uri),
        scopes=params.scopes or [],
        state=params.state,
        code_challenge=params.code_challenge,
        resource=resource,
        expires_at=at + REQUEST_LIFETIME,
    )
    db.add(request)
    await db.flush()
    return request.id


async def open_request(
    db: AsyncSession, request_id: UUID, user_id: UUID, at: datetime
) -> tuple[OAuthRequest, OAuthClient]:
    """The request, now owned by this person, and who asks. The row stays locked until the
    transaction ends, so two people, or two answers, come one after the other.

    404 if it is someone else's, ran out or never was: the answer is the same for all three.
    409 if this person has answered it already.
    """
    request = await db.get(OAuthRequest, request_id, with_for_update=True)
    if request is None or request.expires_at <= at or request.user_id not in (None, user_id):
        raise ApiError("request_not_found", 404)
    if request.decided_at is not None:
        raise ApiError("request_decided", 409)
    request.user_id = user_id
    return request, await db.get_one(OAuthClient, request.oauth_client_id)


async def allow(
    db: AsyncSession, request: OAuthRequest, user_id: UUID, scopes: Sequence[str], at: datetime
) -> str:
    """Connect the agent with these permissions. Returns the code it exchanges for tokens.

    One live connection for a person and an agent: connecting again changes its permissions, also
    for a device that was connected before.
    """
    connection_id = (
        await db.scalars(
            insert(AgentConnection)
            .values(
                user_id=user_id,
                oauth_client_id=request.oauth_client_id,
                scopes=list(scopes),
                created_at=at,
            )
            .on_conflict_do_update(
                index_elements=[AgentConnection.user_id, AgentConnection.oauth_client_id],
                index_where=AgentConnection.revoked_at.is_(None),
                set_={"scopes": list(scopes)},
            )
            .returning(AgentConnection.id)
        )
    ).one()
    code, code_hash = new_token()
    db.add(
        OAuthCode(
            code_hash=code_hash,
            request_id=request.id,
            connection_id=connection_id,
            expires_at=at + CODE_LIFETIME,
        )
    )
    await record(db, AuditAction.agent_connected, actor=user_id, target=str(connection_id))
    return code
