"""Keeps what libraries log about agents free of addresses, ids, tokens and arguments.

`mcp` logs an unexpected error with its message and traceback, and both can quote a row, an
address or a token. At lower levels it logs what the agent sent: tool
names, arguments, headers. The HTTP client logs every address it asks, which for us names the
agent.
"""

import logging

LIBRARY = "mcp"


class _KeepTypeOnly(logging.Handler):
    """Rewrites the record, which then goes on to the real handlers.

    If there are none, as in production, Python prints warnings by itself, but only for loggers
    without any handler. This is one, so it hands them on: a crash must not go unseen.
    """

    def emit(self, record: logging.LogRecord) -> None:
        error = record.exc_info[0] if record.exc_info else None
        what = f"Unexpected {error.__name__}" if error else "Message withheld"
        record.msg = f"{what} at line {record.lineno}"
        record.args = None
        record.exc_info = record.exc_text = record.stack_info = None
        last_resort = logging.lastResort
        if last_resort and not logging.getLogger().handlers and record.levelno >= last_resort.level:
            last_resort.handle(record)


def quiet_library_logs() -> None:
    """Safe to call for every app: the loggers belong to the process.

    A handler on the parent logger, not a `logging.Filter`. Python runs a logger's filters only
    for what is logged on that very logger. Its handlers see everything logged below it too, also
    by modules a later version of the library adds, and before the handlers further up do.
    """
    logging.getLogger(LIBRARY).handlers = [_KeepTypeOnly()]
    for http_client in ("httpx2", "httpcore2"):
        logging.getLogger(http_client).setLevel(logging.WARNING)
