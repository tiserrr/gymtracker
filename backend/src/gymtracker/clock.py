"""The current time, as a function the app can be given.

Code that needs "now" asks `request.app.state.now()` instead of calling `datetime.now()`, so tests
can pass a settable clock to `create_app` and check expiry without waiting.
"""

from collections.abc import Callable
from datetime import UTC, datetime

Clock = Callable[[], datetime]


def utc_now() -> datetime:
    return datetime.now(UTC)
