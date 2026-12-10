import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from gymtracker.config import Settings
from gymtracker.main import create_app


@pytest.fixture
def settings() -> Settings:
    """Settings for tests: explicit values, never read from the environment."""
    return Settings(
        environment="test",
        database_url="postgresql://gymtracker_app:test@localhost:5432/gymtracker_test",
        database_owner_url="postgresql://gymtracker:test@localhost:5432/gymtracker_test",
        public_url="https://testserver",
        secret_key=SecretStr("test-secret-key"),
        email_backend="console",
    )


@pytest.fixture
def client(settings: Settings) -> TestClient:
    # https base URL so Secure cookies round-trip in later tasks (ruling R4).
    return TestClient(create_app(settings), base_url="https://testserver")
