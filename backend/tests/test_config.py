"""Settings from the environment, as the production compose file passes them."""

import pytest

from gymtracker.config import Settings

REQUIRED = {
    "GT_ENVIRONMENT": "prod",
    "GT_DATABASE_URL": "postgresql://gymtracker_app:x@postgres:5432/gymtracker",
    "GT_DATABASE_OWNER_URL": "postgresql://gymtracker:x@postgres:5432/gymtracker",
    "GT_PUBLIC_URL": "https://gymtracker.example.org",
    "GT_SECRET_KEY": "test-secret-key",
}


def test_empty_optional_settings_count_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    """deploy/docker-compose.yml passes every optional setting, empty when `.env` leaves it out
    (`GT_SMTP_HOST: ${GT_SMTP_HOST:-}`). Empty must mean "not set", not an empty value."""
    for name, value in REQUIRED.items():
        monkeypatch.setenv(name, value)
    for name in ("GT_GOOGLE_CLIENT_ID", "GT_GOOGLE_CLIENT_SECRET", "GT_SMTP_HOST", "GT_SMTP_PORT"):
        monkeypatch.setenv(name, "")

    settings = Settings()

    assert settings.google_client_id is None
    assert settings.google_client_secret is None
    assert settings.smtp_host is None
    assert settings.smtp_port == 587


def test_empty_required_setting_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in REQUIRED.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("GT_SECRET_KEY", "")

    with pytest.raises(ValueError, match="secret_key"):
        Settings()


def test_agents_are_off_until_switched_on(settings: Settings) -> None:
    assert settings.agents_enabled is False


@pytest.mark.parametrize(
    "public_url", ["https://gymtracker.example.org", "https://gymtracker.example.org/"]
)
def test_mcp_address_is_exact(settings: Settings, public_url: str) -> None:
    """The token audience is compared as a string, so there is one spelling of it."""
    configured = settings.model_copy(update={"public_url": public_url})

    assert configured.mcp_resource_url == "https://gymtracker.example.org/mcp"
