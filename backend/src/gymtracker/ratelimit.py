"""In-memory sliding-window rate limits (see ADR 0002 for why this is enough).

State lives in this process only: the API runs as one uvicorn worker, and a restart forgets
every count. That is acceptable for abuse limits on sign-in; it is not a billing meter.
"""

import math
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

from fastapi import HTTPException

# Above this many tracked keys, `hit` first drops keys that have gone quiet, so a flood of
# one-off keys (random email addresses) cannot grow memory without bound.
SWEEP_THRESHOLD = 10_000


class RateLimiter:
    """Allows `limit` hits per key in any window of `window_s` seconds."""

    def __init__(
        self, limit: int, window_s: int, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._limit = limit
        self._window_s = window_s
        self._clock = clock
        # Per key, the times of the hits that still count, oldest first.
        self._hits: dict[str, deque[float]] = {}

    def hit(self, key: str) -> bool:
        """Count a request. True if it is allowed, False if the key is over the limit.

        A refused request is not counted, so hammering a blocked key does not extend the block.
        """
        if len(self._hits) > SWEEP_THRESHOLD:
            self.sweep()
        now = self._clock()
        hits = self._live(key, now)
        if len(hits) >= self._limit:
            return False
        hits.append(now)
        self._hits[key] = hits
        return True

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


def enforce(limiter: RateLimiter, key: str) -> None:
    """Raise 429 `rate_limited` (with `Retry-After`) if `key` is over the limit."""
    if not limiter.hit(key):
        raise HTTPException(429, headers={"Retry-After": str(limiter.retry_after(key))})


FIFTEEN_MINUTES = 15 * 60


@dataclass
class RateLimits:
    """Every limit the API applies, one set per app instance."""

    email_start_per_email: RateLimiter = field(
        default_factory=lambda: RateLimiter(5, FIFTEEN_MINUTES)
    )
    email_start_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(20, FIFTEEN_MINUTES)
    )
    email_verify_per_ip: RateLimiter = field(
        default_factory=lambda: RateLimiter(20, FIFTEEN_MINUTES)
    )
    demo_per_ip: RateLimiter = field(default_factory=lambda: RateLimiter(5, 60 * 60))
