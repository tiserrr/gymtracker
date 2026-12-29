"""Application settings, read from `GT_*` environment variables."""

from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Empty means unset: the production compose file passes every optional setting, empty when
    # `.env` leaves it out. A required setting left empty is then refused at startup.
    model_config = SettingsConfigDict(env_prefix="GT_", extra="ignore", env_ignore_empty=True)

    environment: Literal["dev", "test", "prod"]
    # The API connects as the non-owner role `gymtracker_app`, so row-level security applies.
    database_url: str
    # Only migrations use the owner role.
    database_owner_url: str
    public_url: str
    secret_key: SecretStr

    email_backend: Literal["console", "smtp"] = "console"
    smtp_host: str | None = None
    smtp_port: int = 587
    # Always on for a real provider; only the local mail catcher (Mailpit) has no TLS.
    smtp_starttls: bool = True
    smtp_user: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from_address: str | None = None

    google_client_id: SecretStr | None = None
    google_client_secret: SecretStr | None = None

    demo_enabled: bool = True
    # Most demo accounts alive at once; more visitors get 503 `demo_busy` until some expire.
    demo_max_live: int = 500
    # Email sign-in requests (start, and verify) allowed per IP in 15 minutes. Only the e2e API
    # raises it, so retried runs of many sign-ups do not meet a 429.
    email_per_ip_limit: int = 20
    # Demos one IP may start in an hour. Only the e2e API raises it: the run starts more than five.
    demo_per_ip_limit: int = 5
    # Agents that may register themselves from one IP in an hour. Only the e2e API raises it, for
    # the same reason.
    register_agent_per_ip_limit: int = 10
    trusted_proxy_cidr: str = "172.30.77.0/24"
    # Connecting AI agents (stage 2): off until every part of it is finished and reviewed.
    agents_enabled: bool = False

    @property
    def mcp_resource_url(self) -> str:
        """The address of the MCP server, and the exact audience of every agent token."""
        return self.public_url.rstrip("/") + "/mcp"


@lru_cache
def get_settings() -> Settings:
    # Required fields come from the environment, which mypy cannot see.
    return Settings()
