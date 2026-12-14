from collections.abc import Iterator

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel

from gymtracker.body_limit import MAX_BODY_BYTES
from gymtracker.config import Settings
from gymtracker.errors import ApiError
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


def test_body_at_the_limit_is_read(settings: Settings) -> None:
    client = TestClient(create_app(settings), base_url="https://testserver")
    at_limit = b" " * (MAX_BODY_BYTES - 2) + b"{}"

    response = client.post(
        "/api/v1/auth/email/start", content=at_limit, headers={"content-type": "application/json"}
    )

    assert response.status_code == 422  # read and validated, not refused for its size
