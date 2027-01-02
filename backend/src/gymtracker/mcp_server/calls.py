"""`tool_call`: the only way a tool reaches the database.

    async with tool_call("get_profile", Scope.HISTORY_READ) as call:
        ... call.db ...

Inside, PostgreSQL shows only the rows of the person who let the agent in. If the block fails,
nothing it did is kept, the agent gets an error it can act on, and the call leaves its line in the
person's activity all the same.

Make the whole answer inside the block, in the type the tool declares. What fails after it, also the
library's own check of that type, comes after the change is kept: the agent would be told of an
error and might make the change again.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID
from weakref import WeakValueDictionary

from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.db.engine import user_db
from gymtracker.errors import ApiError, log_tool_refusal
from gymtracker.mcp_server.activity import write_line
from gymtracker.mcp_server.auth import current_caller
from gymtracker.mcp_server.results import AgentToolError, from_api_error, tool_error
from gymtracker.oauth.grants import AccessGrant, hold_connection
from gymtracker.oauth.scopes import Scope

logger = logging.getLogger(__name__)

# For one person, over all their agents. Calls that change the same plan wait for each other, and
# each holds one of the 15 database connections that everyone shares.
CALLS_AT_ONCE = 2
WAIT_FOR_TURN_S = 5.0
_turns: WeakValueDictionary[UUID, asyncio.Semaphore] = WeakValueDictionary()  # while in use

# As the Connect page calls them.
_PERMISSION_NAMES = {
    Scope.HISTORY_READ: "Read history",
    Scope.PLANS_WRITE: "Edit plans",
    Scope.WORKOUTS_WRITE: "Log workouts",
    Scope.REHAB_READ: "Use rehab guides",
}


@dataclass
class ToolContext:
    """What a tool works with. One that changes something also says which plan revision or workout
    it made, for the person's activity."""

    grant: AccessGrant
    db: AsyncSession
    at: datetime
    scopes: frozenset[str]  # what the agent may do now; `grant` has what it was at the door
    plan_revision_id: UUID | None = None
    session_id: UUID | None = None


@asynccontextmanager
async def _turn(user_id: UUID) -> AsyncIterator[None]:
    turns = _turns.setdefault(user_id, asyncio.Semaphore(CALLS_AT_ONCE))
    try:
        async with asyncio.timeout(WAIT_FOR_TURN_S):
            await turns.acquire()
    except TimeoutError:
        raise tool_error(
            "busy", "Too many calls at the same time. Nothing was done. Make them one by one."
        ) from None
    try:
        yield
    finally:
        turns.release()


def _not_allowed(scope: Scope) -> AgentToolError:
    return tool_error(
        "missing_permission",
        f'The person did not allow "{_PERMISSION_NAMES[scope]}". Tell them that connecting again '
        "lets them change it. Do not try again before that.",
    )


@asynccontextmanager
async def tool_call(name: str, scope: Scope) -> AsyncIterator[ToolContext]:
    """`name` is the tool's own, and never anything the agent sent: it is logged and stored."""
    caller = current_caller()
    grant = caller.grant
    limiter, key = caller.limits.agent_calls_per_connection, str(grant.connection_id)
    if not limiter.hit(key):
        # Without a line in the activity: this limit also bounds how many rows an agent can make.
        log_tool_refusal(name, "rate_limited")
        wait = limiter.retry_after(key)
        raise tool_error("rate_limited", f"Too many calls. Wait {wait} seconds, then go on.")

    context: ToolContext | None = None
    error: AgentToolError | None = None
    try:
        if scope not in grant.scopes:
            raise _not_allowed(scope)
        async with _turn(grant.user_id), user_db(grant.user_id) as db:
            allowed_now = await hold_connection(db, grant)
            if allowed_now is None:
                raise tool_error(
                    "access_ended", "The person ended this connection. Nothing was done."
                )
            if scope not in allowed_now:  # taken away while the call waited
                raise _not_allowed(scope)
            context = ToolContext(grant, db, caller.at, allowed_now)
            yield context
    except AgentToolError as refusal:
        error = refusal
    except ApiError as refusal:
        error = from_api_error(refusal)
    except Exception as unexpected:
        logger.error("Unexpected %s in tool %s", type(unexpected).__name__, name)
        error = tool_error(
            "internal_error",
            "Something went wrong in GymTracker. Before you try again, read the data to see "
            "whether anything changed.",
        )
    await write_line(
        grant,
        tool=name,
        at=caller.at,
        error_code=error.code if error else None,
        plan_revision_id=context.plan_revision_id if context and not error else None,
        session_id=context.session_id if context and not error else None,
    )
    if error is not None:
        log_tool_refusal(name, error.code)
        raise error from None
