import json

from gymtracker.export_openapi import openapi_json


def test_export_builds_the_schema_without_a_server_or_environment() -> None:
    schema = json.loads(openapi_json())

    assert "/api/v1/auth/me" in schema["paths"]
    assert "/api/v1/auth/providers" in schema["paths"]
    # Switched off in production, but the web app's types need them.
    assert "/api/v1/oauth/requests/{request_id}/decision" in schema["paths"]
