import logging
from collections.abc import Iterator
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel
from starlette.types import Message, Receive, Scope, Send

from conftest import SignIn
from gymtracker.auth.sessions import find_live_session
from gymtracker.body_limit import MAX_BODY_BYTES
from gymtracker.config import Settings
from gymtracker.errors import ApiError, UnexpectedErrors
from gymtracker.main import create_app


class Payload(BaseModel):
    reps: int


def _app_with_probe_routes(settings: Settings) -> FastAPI:
    app = create_app(settings)

    @app.post("/api/v1/_probe/validate")
    def validate(payload: Payload) -> None:  # pragma: no cover - body never runs
        return None

    @app.get("/api/v1/_probe/api-error")
    def api_error() -> None:
        raise ApiError("set_locked", 409, {"set_id": "abc"})

    return app


def test_api_error_uses_envelope(settings: Settings) -> None:
    client = TestClient(_app_with_probe_routes(settings), base_url="https://testserver")

    response = client.get("/api/v1/_probe/api-error")

    assert response.status_code == 409
    assert response.json() == {"error": {"code": "set_locked", "detail": {"set_id": "abc"}}}


def test_validation_error_lists_field_paths(settings: Settings) -> None:
    client = TestClient(_app_with_probe_routes(settings), base_url="https://testserver")

    response = client.post("/api/v1/_probe/validate", json={"reps": "many"})

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "invalid_input"
    assert error["detail"]["fields"] == ["body.reps"]


def test_http_exception_headers_survive(settings: Settings) -> None:
    app = create_app(settings)

    @app.get("/api/v1/_probe/limited")
    def limited() -> None:
        raise HTTPException(429, headers={"Retry-After": "30"})

    response = TestClient(app, base_url="https://testserver").get("/api/v1/_probe/limited")

    assert response.status_code == 429
    assert response.headers["Retry-After"] == "30"
    assert response.json()["error"]["code"] == "rate_limited"


def test_oversized_body_is_413(settings: Settings) -> None:
    client = TestClient(create_app(settings), base_url="https://testserver")
    too_big = b"x" * (MAX_BODY_BYTES + 1)

    response = client.post(
        "/api/v1/auth/email/start", content=too_big, headers={"content-type": "application/json"}
    )

    assert response.status_code == 413
    assert response.json() == {"error": {"code": "body_too_large", "detail": None}}


def test_oversized_body_without_length_is_413(settings: Settings) -> None:
    """A chunked upload announces no length, so the limit is counted as the body arrives."""
    client = TestClient(create_app(settings), base_url="https://testserver")

    def chunks() -> Iterator[bytes]:
        for _ in range(MAX_BODY_BYTES // 65536 + 2):
            yield b"x" * 65536

    response = client.post(
        "/api/v1/auth/email/start", content=chunks(), headers={"content-type": "application/json"}
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "body_too_large"
    assert response.headers["Cache-Control"] == "no-store"


def test_body_at_the_limit_is_read(settings: Settings) -> None:
    client = TestClient(create_app(settings), base_url="https://testserver")
    at_limit = b" " * (MAX_BODY_BYTES - 2) + b"{}"

    response = client.post(
        "/api/v1/auth/email/start", content=at_limit, headers={"content-type": "application/json"}
    )

    assert response.status_code == 422  # read and validated, not refused for its size


async def test_a_large_body_never_reaches_the_csrf_lookup(
    api: httpx2.AsyncClient, sign_in: SignIn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The body limit runs first: refusing an oversized upload must not cost a database query."""
    await sign_in(api, "ada@example.org")
    lookups = 0

    async def counted_lookup(*args: Any) -> Any:
        nonlocal lookups
        lookups += 1
        return await find_live_session(*args)

    monkeypatch.setattr("gymtracker.auth.csrf.find_live_session", counted_lookup)

    refused = await api.post("/api/v1/sync", content=b"x" * (MAX_BODY_BYTES + 1))

    assert refused.status_code == 413
    assert refused.json() == {"error": {"code": "body_too_large", "detail": None}}
    assert refused.headers["Cache-Control"] == "no-store"
    assert lookups == 0
    # The counter does count: a small body gets as far as the lookup, and has no CSRF token.
    assert (await api.post("/api/v1/sync", content=b"{}")).status_code == 403
    assert lookups == 1


SECRET_VALUE = "ada@example.org weighs 61.2"


def test_unexpected_error_uses_the_envelope_and_logs_type_and_route_only(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(settings)

    @app.get("/api/v1/_probe/broken/{item_id}")
    def broken(item_id: str) -> None:
        raise RuntimeError(SECRET_VALUE)

    # `TestClient` raises whatever leaves the app, so an answer here also proves that nothing
    # reaches uvicorn, which would log the message and the traceback.
    with caplog.at_level(logging.DEBUG):
        response = TestClient(app, base_url="https://testserver").get(
            "/api/v1/_probe/broken/id-4711?token=abc"
        )

    assert response.status_code == 500
    assert response.json() == {"error": {"code": "internal_error", "detail": None}}
    assert response.headers["Cache-Control"] == "no-store"
    ours = [record for record in caplog.records if record.name.startswith("gymtracker")]
    assert [record.getMessage() for record in ours] == [
        "Unexpected RuntimeError at /api/v1/_probe/broken/{item_id}"
    ]
    assert ours[0].levelno == logging.ERROR
    assert ours[0].exc_info is None
    assert SECRET_VALUE not in caplog.text  # nor through any other logger


async def test_an_error_after_the_answer_began_is_logged_and_goes_no_further(
    app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    """Too late for a 500. The answer stays unfinished, so the server closes the connection and
    the caller can tell; what must not happen is the exception reaching uvicorn's log."""

    async def fails_midway(_: Scope, __: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise ValueError(SECRET_VALUE)

    sent: list[Message] = []

    async def send(message: Message) -> None:
        sent.append(message)

    async def receive() -> Message:  # pragma: no cover - nothing reads the body
        return {"type": "http.disconnect"}

    scope = {"type": "http", "method": "GET", "path": "/api/v1/health", "app": app}
    await UnexpectedErrors(fails_midway)(scope, receive, send)

    assert [message["type"] for message in sent] == ["http.response.start"]
    assert "Unexpected ValueError at /api/v1/health" in caplog.text
    assert SECRET_VALUE not in caplog.text
