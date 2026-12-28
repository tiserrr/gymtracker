"""Print the API's OpenAPI schema as JSON, for `make gen-api` (frontend types).

Builds the app with placeholder settings and asks FastAPI for the schema: no server, database
or environment variables are needed, and nothing is connected (the lifespan never runs).
"""

import json

from pydantic import SecretStr

from gymtracker.config import Settings
from gymtracker.main import create_app

_PLACEHOLDER_SETTINGS = Settings(
    environment="dev",  # the schema is switched off in prod
    database_url="postgresql://unused@localhost/unused",
    database_owner_url="postgresql://unused@localhost/unused",
    public_url="http://localhost:5173",
    secret_key=SecretStr("schema-export-only"),
    agents_enabled=True,  # the web app has their pages, and asks the server if they are on
)


def openapi_json() -> str:
    app = create_app(_PLACEHOLDER_SETTINGS, maintenance_interval_s=None)
    return json.dumps(app.openapi(), indent=2, sort_keys=True) + "\n"


if __name__ == "__main__":
    print(openapi_json(), end="")
