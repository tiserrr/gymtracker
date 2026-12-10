from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel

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
