"""In-memory sliding-window rate limits (see ADR 0002 for why this is enough).

State lives in this process only: the API runs as one uvicorn worker, and a restart forgets
every count. That is acceptable for abuse limits on sign-in; it is not a billing meter.
"""

import math
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field, fields

from fastapi import HTTPException

# Above this many tracked keys, `hit` first drops keys that have gone quiet, so a flood of
# one-off keys (random email addresses) cannot grow memory without bound.
SWEEP_THRESHOLD = 10_000


class RateLimiter:
    """Allows `limit` hits per key in any window of `window_s` seconds."""

    def __init__(
        self,
        limit: int,
        window_s: int,
        clock: Callable[[], float] = time.monotonic,
        sweep_threshold: int = SWEEP_THRESHOLD,
    ) -> None:
        self._limit = limit
        self._window_s = window_s
        self._clock = clock
        self._sweep_threshold = sweep_threshold
        self._sweep_above = sweep_threshold
        # Per key, the times of the hits that still count, oldest first.
        self._hits: dict[str, deque[float]] = {}

    def hit(self, key: str) -> bool:
        """Count a request. True if it is allowed, False if the key is over the limit.

        A refused request is not counted, so hammering a blocked key does not extend the block.
        """
        if not self.allows(key):
            return False
        self._hits.setdefault(key, deque()).append(self._clock())
        return True

    def allows(self, key: str) -> bool:
        """Would `hit` allow this key now? Counts nothing."""
        if len(self._hits) > self._sweep_above:
            self.sweep()
            # If most keys are still live, the next sweep waits until the table has doubled.
            # A flood of live keys then costs a few scans in all, not a full scan per request.
            self._sweep_above = max(self._sweep_threshold, 2 * len(self._hits))
        return len(self._live(key, self._clock())) < self._limit

    def retry_after(self, key: str) -> int:
        """Whole seconds until `key` may hit again (at least 1)."""
        now = self._clock()
        hits = self._live(key, now)
        if len(hits) < self._limit:
            return 1
        return max(1, math.ceil(hits[0] + self._window_s - now))

    def sweep(self) -> None:
        """Forget keys with no hit inside the window."""
        now = self._clock()
        for key in list(self._hits):
            self._live(key, now)

    def tracked_keys(self) -> int:
        return len(self._hits)

    def _live(self, key: str, now: float) -> deque[float]:
        """The key's hits inside the window; forgets the key when none are left."""
        hits = self._hits.get(key)
        if hits is None:
            return deque()
        while hits and hits[0] <= now - self._window_s:
            hits.popleft()
        if not hits:
            del self._hits[key]
        return hits


def hit_all(*checks: tuple[RateLimiter, str]) -> bool:
    """Count a request against every limit, or against none if one of them is reached."""
    allowed = all(limiter.allows(key) for limiter, key in checks)
    if allowed:
        for limiter, key in checks:
            limiter.hit(key)
    return allowed


def enforce(*checks: tuple[RateLimiter, str]) -> None:
    """Raise 429 `rate_limited` (with `Retry-After`) if any `(limiter, key)` is over its limit.

    Every limit is checked before any is counted, so a request one limit refuses does not use
    up another (a retried address must not eat the budget of everyone behind the same IP).
    """
    for limiter, key in checks:
        if not limiter.allows(key):
            raise HTTPException(429, headers={"Retry-After": str(limiter.retry_after(key))})
    hit_all(*checks)


ONE_MINUTE = 60
FIVE_MINUTES = 5 * 60
FIFTEEN_MINUTES = 15 * 60
ONE_HOUR = 60 * 60
DEMO_PER_IP_LIMIT = 5
EMAIL_PER_IP_LIMIT = 20
REGISTER_AGENT_PER_IP_LIMIT = 10
# Google sign-in, start and callback together, per address: a real sign-in uses two.
GOOGLE_LIMIT = 30
# Per user, over all signed-in routes together. The app itself stays far below this: opening the
# plan asks for about 20 things at once, and a workout sends a request per set.
SIGNED_IN_LIMIT = 600


@dataclass
class RateLimits:
    """Every limit the API applies, one set per app instance.

    Every field is a `RateLimiter`, and `sweep` goes over all of them, so a limiter added here is
    swept too. A test fails if one is made anywhere else.
    """

    email_start_per_email: RateLimiter = field(
        default_factory=lambda: RateLimiter(5, FIFTEEN_MINUTES)
    )
    email_start_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(EMAIL_PER_IP_LIMIT, FIFTEEN_MINUTES)
    )
    email_verify_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(EMAIL_PER_IP_LIMIT, FIFTEEN_MINUTES)
    )
    demo_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(DEMO_PER_IP_LIMIT, ONE_HOUR)
    )
    google_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(GOOGLE_LIMIT, FIFTEEN_MINUTES)
    )
    signed_in_per_user: RateLimiter = field(
        default_factory=lambda: RateLimiter(SIGNED_IN_LIMIT, ONE_MINUTE)
    )

    # Agents that register themselves. Each is a row on the disk everyone's workouts are on, so
    # there is a limit over all callers too.
    register_client_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(REGISTER_AGENT_PER_IP_LIMIT, ONE_HOUR)
    )
    register_client_total: RateLimiter = field(default_factory=lambda: RateLimiter(300, ONE_HOUR))
    # An agent that asks a person to let it in. Each is a row too, and needs no account.
    agent_request_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(30, FIFTEEN_MINUTES)
    )
    agent_request_total: RateLimiter = field(
        default_factory=lambda: RateLimiter(1000, FIFTEEN_MINUTES)
    )
    # Exchanging, refreshing and revoking tokens, for one agent from one address.
    agent_token_per_client: RateLimiter = field(default_factory=lambda: RateLimiter(60, ONE_MINUTE))
    # Each refresh is two rows, one kept for 30 days, so this bounds what one person can store.
    agent_refresh_per_user: RateLimiter = field(default_factory=lambda: RateLimiter(120, ONE_HOUR))
    # The MCP server (`mcp_server/`, ADR 0009). Wrong tokens from one address: past this, its tokens
    # are looked up one at a time.
    agent_token_refused_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(60, ONE_MINUTE)
    )
    # Everything one connected agent sends. Above the limit on tool calls, so that an agent which
    # calls too often meets that one first: its answer says what to do.
    agent_requests_per_connection: RateLimiter = field(
        default_factory=lambda: RateLimiter(300, ONE_MINUTE)
    )
    agent_calls_per_connection: RateLimiter = field(
        default_factory=lambda: RateLimiter(120, ONE_MINUTE)
    )
    # Documents fetched because someone named their address (`oauth/cimd.py` says why three).
    client_document_each: RateLimiter = field(default_factory=lambda: RateLimiter(3, FIVE_MINUTES))
    new_client_document_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(10, FIFTEEN_MINUTES)
    )
    new_client_document_total: RateLimiter = field(
        default_factory=lambda: RateLimiter(100, FIFTEEN_MINUTES)
    )
    connected_client_document_total: RateLimiter = field(
        default_factory=lambda: RateLimiter(100, FIFTEEN_MINUTES)
    )

    def sweep(self) -> None:
        """Forget every address and user id whose window has passed. Run by the maintenance loop:
        otherwise a key that never comes back would stay until the next restart."""
        for each in fields(self):
            limiter: RateLimiter = getattr(self, each.name)
            limiter.sweep()
