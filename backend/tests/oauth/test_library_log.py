"""The library logs unexpected errors with their message and traceback, and at lower levels names of
tools, arguments and headers. We keep only the type."""

import importlib
import logging
import pkgutil

import mcp.server
import mcp.shared
import pytest
from mcp.server.auth.handlers.authorize import AuthorizationHandler
from starlette.requests import Request

from gymtracker.config import Settings
from gymtracker.main import create_app
from gymtracker.oauth.library_log import quiet_library_logs

PRIVATE = "row of ada@example.org"


class Broken:
    async def get_client(self, _: str) -> None:
        raise RuntimeError(PRIVATE)


@pytest.fixture(autouse=True)
def _quiet() -> None:
    quiet_library_logs()
    quiet_library_logs()  # each app does this


async def test_an_unexpected_error_in_a_handler_logs_its_type_only(
    caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str]
) -> None:
    caplog.set_level(logging.DEBUG)
    query = b"client_id=x&response_type=code&code_challenge=y"
    scope = {"type": "http", "method": "GET", "path": "/", "headers": [], "query_string": query}

    # It answers "server_error" by asking for the client once more, which fails again.
    with pytest.raises(RuntimeError):
        await AuthorizationHandler(Broken()).handle(Request(scope))  # type: ignore[arg-type]

    [record] = caplog.records
    assert record.name == "mcp.server.auth.handlers.authorize"
    assert record.getMessage().startswith("Unexpected RuntimeError at line ")
    assert PRIVATE not in caplog.text
    assert PRIVATE not in capsys.readouterr().err


def test_an_app_with_agents_quiets_the_library(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    logging.getLogger("mcp").handlers = []

    create_app(settings.model_copy(update={"agents_enabled": True}))
    logging.getLogger("mcp.server.auth.handlers.token").error(PRIVATE)

    assert len(caplog.records) == 1
    assert PRIVATE not in caplog.text


# One would start a server; the other only says that it was renamed.
NOT_IMPORTED = ("__main__", "mcp.server.fastmcp")


def library_loggers() -> set[str]:
    """Every logger of the library's server side, found by importing all of it."""
    for package in (mcp.server, mcp.shared):
        for module in pkgutil.walk_packages(package.__path__, f"{package.__name__}."):
            if not module.name.endswith(NOT_IMPORTED):
                importlib.import_module(module.name)
    known = logging.getLogger().manager.loggerDict
    return {
        name
        for name, found in known.items()
        if name.startswith("mcp") and isinstance(found, logging.Logger)
    }


def test_every_logger_of_the_library(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    names = [*sorted(library_loggers() - {"mcp"}), "mcp.added_later"]
    assert {
        "mcp.server.auth.middleware.bearer_auth",
        "mcp.server.mcpserver.server",
        "mcp.server.streamable_http",
        "mcp.server.transport_security",
        "mcp.shared.jsonrpc_dispatcher",
    } < set(names)

    for name in names:
        logging.getLogger(name).warning("Token resource %r", PRIVATE, stack_info=True)

    assert PRIVATE not in caplog.text
    assert [record.name for record in caplog.records] == names  # each is still one line


def test_its_trouble_is_still_printed_when_nothing_else_prints_it(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """In production no handler is set up, and Python then prints warnings by itself. But not for a
    logger that has a handler, which ours is: a crash of the library would go unseen."""
    monkeypatch.setattr(logging.getLogger(), "handlers", [])
    try:
        raise RuntimeError(PRIVATE)
    except RuntimeError:
        logging.getLogger("mcp.server.streamable_http").exception("Error handling %s", PRIVATE)
    logging.getLogger("mcp.server.streamable_http").info("Session %s", PRIVATE)

    printed = capsys.readouterr().err
    assert printed.startswith("Unexpected RuntimeError at line ")
    assert printed.count("\n") == 1
    assert PRIVATE not in printed


def test_the_http_client_does_not_log_addresses(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    logging.getLogger("httpx2").info("HTTP Request: GET %s", PRIVATE)
    logging.getLogger("httpcore2.connection").debug("connect_tcp.started host=%s", PRIVATE)

    assert PRIVATE not in caplog.text
