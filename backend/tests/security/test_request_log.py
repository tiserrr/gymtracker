"""The request log says which address was asked for, never the part after the `?`.

That part can hold what a person typed, a one-time code, or which agent someone is connecting,
beside their IP address (docs/privacy/dpia.md, R6).
"""

import asyncio
import logging
import re
import socket

import httpx2
import pytest
import uvicorn
import yaml
from fastapi import FastAPI

from conftest import BACKEND_DIR

DEPLOY = BACKEND_DIR.parent / "deploy"


async def test_no_request_line_has_a_query(
    app: FastAPI, caplog: pytest.LogCaptureFixture, capfd: pytest.CaptureFixture[str]
) -> None:
    """With the real server, so an update that logs in another way is noticed."""
    with socket.socket() as listening:
        listening.bind(("127.0.0.1", 0))
        address = f"http://127.0.0.1:{listening.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app, lifespan="off"))  # its usual log settings
        caplog.set_level(logging.DEBUG)
        logging.getLogger("uvicorn.access").addHandler(caplog.handler)
        running = asyncio.create_task(server.serve(sockets=[listening]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    await asyncio.sleep(0.01)
            async with httpx2.AsyncClient(base_url=address, trust_env=False) as http:
                await http.get("/api/v1/health?q=private")
                await http.get("/api/v1/nowhere/a%3Fb?state=private&x=%22?private")
                await http.get("/mcp?access_token=private")  # a token never belongs there
                upgrade = {"Connection": "Upgrade", "Upgrade": "websocket"}
                await http.get("/api/v1/health?q=private", headers=upgrade)
        finally:
            server.should_exit = True
            await running
            logging.getLogger("uvicorn.access").removeHandler(caplog.handler)

    lines = [r.getMessage() for r in caplog.records if r.name == "uvicorn.access"]
    assert [line.split(" - ")[1] for line in lines] == [
        '"GET /api/v1/health HTTP/1.1" 200',
        '"GET /api/v1/nowhere/a%3Fb HTTP/1.1" 404',
        '"GET /mcp HTTP/1.1" 404',
        '"GET /api/v1/health HTTP/1.1" 200',
    ]
    printed = capfd.readouterr()
    assert "GET /api/v1/health HTTP/1.1" in printed.out
    ours = [r.getMessage() for r in caplog.records if r.name.startswith(("uvicorn", "gymtracker"))]
    assert "private" not in printed.out + printed.err + "\n".join(ours)


def test_every_container_log_has_a_size_limit() -> None:
    """Docker keeps what a container prints without a limit unless told otherwise, and the API's
    lines hold IP addresses. The privacy page says the log has a fixed size."""
    services = yaml.safe_load((DEPLOY / "docker-compose.yml").read_text("utf-8"))["services"]

    assert {"postgres", "api", "web"} <= set(services)
    for name, service in services.items():
        assert service.get("logging") == {
            "driver": "json-file",
            "options": {"max-size": "10m", "max-file": "3"},
        }, name


def test_the_database_does_not_log_the_row_it_refuses() -> None:
    """By default PostgreSQL logs the values of a refused row, except for a role that row-level
    security applies to. Sign-in tables have none and hold email addresses. `terse` covers all."""
    services = yaml.safe_load((DEPLOY / "docker-compose.yml").read_text("utf-8"))["services"]

    assert services["postgres"]["command"] == ["postgres", "-c", "log_error_verbosity=terse"]


@pytest.mark.parametrize("file", ["Caddyfile", "edge-site/gymtracker.caddy"])
def test_the_web_servers_log_no_addresses(file: str) -> None:
    """Caddy keeps no request log unless told to with `log`. It does log an error of its own, such
    as an API that does not answer, with the whole address, unless `handle_errors` answers it."""
    text = (DEPLOY / file).read_text("utf-8")
    lines = [line.split("#")[0].strip() for line in text.splitlines()]

    assert not [line for line in lines if re.match(r"(log( \{)?|debug|log_credentials)$", line)]
    for site in re.split(r"^(?=\S.*\{$)", text, flags=re.MULTILINE):
        if "reverse_proxy" in site:
            assert "handle_errors {" in site


def test_our_web_server_cuts_the_query_from_its_own_warnings() -> None:
    """An answer the API breaks off is logged all the same. Tried by hand with a real Caddy."""
    text = (DEPLOY / "Caddyfile").read_text("utf-8")

    assert "log default {" in text
    assert 'request>uri regexp `\\?.*` ""' in text
    assert "request>headers delete" in text
