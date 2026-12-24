"""Keeps the part after the `?` out of uvicorn's request log.

Each line also has the caller's IP address. The query can hold what a person typed, a one-time
sign-in code, or which agent they are connecting (docs/privacy/dpia.md, R6).
"""

import logging


def _without_queries(record: logging.LogRecord) -> bool:
    """Cuts every text at its first `?`. All of them, not the third, so that it still holds if
    uvicorn puts its values in another order."""
    if isinstance(record.args, tuple):
        record.args = tuple(
            value.split("?", 1)[0] if isinstance(value, str) else value for value in record.args
        )
    return True


def keep_queries_out_of_the_request_log() -> None:
    """Safe to call for every app: a filter is added once. uvicorn sets its loggers up before it
    makes the app, so this comes after."""
    logging.getLogger("uvicorn.access").addFilter(_without_queries)
