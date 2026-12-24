"""The library logs an unexpected error with its message and traceback. We keep only the type."""

import importlib
import logging
import pkgutil

import mcp.server.auth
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
    logging.getLogger("mcp.server.auth").handlers = []

    create_app(settings.model_copy(update={"agents_enabled": True}))
    logging.getLogger("mcp.server.auth.handlers.token").error(PRIVATE)

    assert len(caplog.records) == 1
    assert PRIVATE not in caplog.text


def library_loggers() -> list[str]:
    """Every logger the library's sign-in code has, found by importing all of it."""
    package = mcp.server.auth
    names = [m.name for m in pkgutil.walk_packages(package.__path__, f"{package.__name__}.")]
    for name in names:
        importlib.import_module(name)
    return [name for name in names if hasattr(importlib.import_module(name), "logger")]


def test_every_logger_of_the_librarys_sign_in_code(caplog: pytest.LogCaptureFixture) -> None:
    names = [*library_loggers(), "mcp.server.auth.added_later"]
    assert "mcp.server.auth.middleware.bearer_auth" in names

    for name in names:
        logging.getLogger(name).warning("Token resource %r", PRIVATE, stack_info=True)

    assert PRIVATE not in caplog.text
    assert [record.name for record in caplog.records] == names  # each is still one line


def test_the_http_client_does_not_log_addresses(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    logging.getLogger("httpx2").info("HTTP Request: GET %s", PRIVATE)
    logging.getLogger("httpcore2.connection").debug("connect_tcp.started host=%s", PRIVATE)

    assert PRIVATE not in caplog.text
