"""Who is calling the MCP server. Asked anew for every request, before the library sees it.

Only the token counts: never the session cookie, and never anything in the address. The library
then makes the 401 that tells an agent how to sign in.
"""

import asyncio
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime

from fastapi import HTTPException, Request
from mcp.server.auth.provider import AccessToken, TokenVerifier

from gymtracker.clientip import client_network
from gymtracker.db.engine import system_db
from gymtracker.errors import log_refusal
from gymtracker.oauth.grants import AccessGrant, verify_access_token
from gymtracker.ratelimit import RateLimits, enforce

# What `new_token` makes. Anything else is no token of ours, and costs no database query.
_BEARER = re.compile(r"bearer ([A-Za-z0-9_-]{43})", re.IGNORECASE)
WAIT_IN_LINE_S = 2.0
LOOKUPS_AT_ONCE = 3  # of the 15 database connections that everyone shares


@dataclass(frozen=True)
class Caller:
    """The agent behind this request, and what a tool needs to serve it."""

    grant: AccessGrant
    limits: RateLimits
    at: datetime


_caller: ContextVar[Caller | None] = ContextVar("agent_caller", default=None)


@contextmanager
def calling(caller: Caller | None) -> Iterator[None]:
    """For the length of one request. The library carries it into the tasks it starts."""
    token = _caller.set(caller)
    try:
        yield
    finally:
        _caller.reset(token)


def current_caller() -> Caller:
    caller = _caller.get()
    if caller is None:
        raise RuntimeError("called outside a request with a valid token")
    return caller


def current_grant() -> AccessGrant:
    """Whose data this call is for, and what it may do."""
    return current_caller().grant


class CheckedAtTheDoor(TokenVerifier):
    """Tells the library what `Door` found. It is not told when the token runs out: it would
    compare that with a clock of its own."""

    async def verify_token(self, token: str) -> AccessToken | None:
        caller = _caller.get()
        if caller is None:
            return None
        grant = caller.grant
        return AccessToken(
            token=token,
            client_id=str(grant.connection_id),
            scopes=sorted(grant.scopes),
            resource=grant.resource,
            subject=str(grant.user_id),
        )


class Door:
    """Checks tokens, and limits who may ask (ADR 0009)."""

    def __init__(self) -> None:
        self._usual = asyncio.Semaphore(LOOKUPS_AT_ONCE)
        self._line = asyncio.Semaphore(1)

    async def check(self, request: Request) -> Caller | None:
        """The caller, or None without a token that is good here. 429 past a limit."""
        headers = request.headers.getlist("authorization")
        if not headers:
            return None  # how every agent begins, so not worth a line in the log
        state = request.app.state
        limits: RateLimits = state.rate_limits
        at: datetime = state.now()
        bearer = _BEARER.fullmatch(headers[0]) if len(headers) == 1 else None
        grant = await self._look_up(request, limits, bearer[1], at) if bearer else None
        # Made for this server and no other: the exact address, as the agent had to name it.
        if grant is None or grant.resource != state.settings.mcp_resource_url:
            log_refusal(request, "agent_token_refused")
            if bearer:
                limits.agent_token_refused_per_ip.hit(client_network(request))
            return None
        enforce((limits.agent_requests_per_connection, str(grant.connection_id)))
        return Caller(grant, limits, at)

    async def _look_up(
        self, request: Request, limits: RateLimits, token: str, at: datetime
    ) -> AccessGrant | None:
        """A few at a time, so that a flood does not hold all database connections. When many wrong
        tokens came from this address, one at a time, in a line apart from everyone else's. Not
        refused outright: everyone who uses the same assistant may call from the same address, and
        a stranger could lock them out.
        """
        trusted = limits.agent_token_refused_per_ip.allows(client_network(request))
        line = self._usual if trusted else self._line
        try:
            async with asyncio.timeout(WAIT_IN_LINE_S):
                await line.acquire()
        except TimeoutError:
            raise HTTPException(429, headers={"Retry-After": "5"}) from None
        try:
            return await _verify(token, at)
        finally:
            line.release()


async def _verify(token: str, at: datetime) -> AccessGrant | None:
    async with system_db() as db:  # short, and never the one a tool works in
        return await verify_access_token(db, token, at)
