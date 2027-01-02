"""Settings, terms, health-data consent, export and account deletion."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import httpx2
import pytest
from fastapi import Depends, FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from conftest import SignedInClient
from gymtracker.audit.models import AuditLog
from gymtracker.db.engine import system_db
from gymtracker.users import consent, export
from gymtracker.users.consent import require_health_consent
from gymtracker.users.models import User

SETTINGS = "/api/v1/me/settings"
DEFAULT_SETTINGS: dict[str, Any] = {
    "units": "kg",
    "timezone": "UTC",
    "locale": "en",
    "increments": {
        "barbell": 2.5,
        "dumbbell": 2.0,
        "machine": 5.0,
        "cable": 2.5,
        "kettlebell": 4.0,
        "other": 1.0,
    },
    "default_seconds_per_rep": 3.0,
    "default_setup_s": 60,
}


@pytest.fixture(autouse=True)
def _isolated_registries(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Later tasks register hooks and exporters at import time; tests start from empty ones."""
    monkeypatch.setattr(consent, "on_health_consent_withdrawn", [])
    monkeypatch.setattr(export, "_exporters", {})
    yield


# --- settings and terms -----------------------------------------------------------------------


async def test_settings_default_values(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    response = await ada.get(SETTINGS)

    assert response.status_code == 200
    assert response.json() == DEFAULT_SETTINGS


async def test_settings_update_round_trips(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    changed = {
        **DEFAULT_SETTINGS,
        "units": "lb",
        "timezone": "Europe/Berlin",
        "default_seconds_per_rep": 2.5,
        "default_setup_s": 90,
        "increments": {**DEFAULT_SETTINGS["increments"], "barbell": 1.25},
    }

    put = await ada.put(SETTINGS, json=changed)

    assert put.status_code == 200
    assert put.json() == changed
    assert (await ada.get(SETTINGS)).json() == changed
    me = (await ada.get("/api/v1/auth/me")).json()
    assert me["settings"] == changed


async def test_invalid_timezone_rejected(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    for bad in ("Mars/Olympus", "", "../etc/passwd"):
        response = await ada.put(SETTINGS, json={**DEFAULT_SETTINGS, "timezone": bad})
        assert response.status_code == 422, bad
        assert response.json()["error"]["code"] == "invalid_input"
    assert (await ada.get(SETTINGS)).json()["timezone"] == "UTC"


@pytest.mark.parametrize(
    "change",
    [
        {"units": "stone"},
        {"locale": "de"},
        {"default_seconds_per_rep": 0.5},
        {"default_seconds_per_rep": 11},
        {"default_setup_s": -1},
        {"default_setup_s": 601},
        {"increments": {**DEFAULT_SETTINGS["increments"], "barbell": 0.1}},
        {"increments": {**DEFAULT_SETTINGS["increments"], "barbell": 21}},
        {"increments": {"barbell": 2.5}},
    ],
)
async def test_settings_out_of_range_rejected(
    signed_in_client: SignedInClient, change: dict[str, Any]
) -> None:
    ada = await signed_in_client("ada@example.org")

    response = await ada.put(SETTINGS, json={**DEFAULT_SETTINGS, **change})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


async def test_settings_need_sign_in(api: httpx2.AsyncClient) -> None:
    assert (await api.get(SETTINGS)).status_code == 401


async def test_accepting_terms(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")
    assert (await ada.get("/api/v1/auth/me")).json()["needs_terms"] is True

    assert (await ada.post("/api/v1/me/terms")).status_code == 204

    assert (await ada.get("/api/v1/auth/me")).json()["needs_terms"] is False


# --- health consent ---------------------------------------------------------------------------


async def test_giving_consent_is_audited(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    assert (await ada.post("/api/v1/me/consent/health")).status_code == 204

    assert (await ada.get("/api/v1/auth/me")).json()["health_consent"] is True
    assert await _audit_actions() == ["consent_given", "sign_in"]


async def test_consent_withdraw_clears_pain(signed_in_client: SignedInClient) -> None:
    """The route runs every registered hook inside the user's row-level-security transaction."""
    seen: list[str] = []

    async def stub_hook(db: AsyncSession) -> None:
        # Stands in for Task 11's "set performed_sets.pain = NULL".
        seen.append(str(await db.scalar(text("SELECT current_setting('app.user_id')"))))

    consent.on_health_consent_withdrawn.append(stub_hook)
    ada = await signed_in_client("ada@example.org")
    await ada.post("/api/v1/me/consent/health")

    response = await ada.delete("/api/v1/me/consent/health")

    assert response.status_code == 204
    me = (await ada.get("/api/v1/auth/me")).json()
    assert me["health_consent"] is False
    assert seen == [me["id"]]
    assert "consent_withdrawn" in await _audit_actions()


async def test_withdrawing_without_consent_still_runs_hooks(
    signed_in_client: SignedInClient,
) -> None:
    calls: list[int] = []

    async def stub_hook(db: AsyncSession) -> None:
        calls.append(1)

    consent.on_health_consent_withdrawn.append(stub_hook)
    ada = await signed_in_client("ada@example.org")

    assert (await ada.delete("/api/v1/me/consent/health")).status_code == 204
    # Clearing is idempotent, so the hooks run even when consent was already off.
    assert calls == [1]


async def test_require_health_consent_dependency(
    app: FastAPI, signed_in_client: SignedInClient
) -> None:
    @app.get("/api/v1/_probe", dependencies=[Depends(require_health_consent)])
    async def probe() -> dict[str, bool]:
        return {"ok": True}

    ada = await signed_in_client("ada@example.org")

    refused = await ada.get("/api/v1/_probe")
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "health_consent_required"

    await ada.post("/api/v1/me/consent/health")
    assert (await ada.get("/api/v1/_probe")).json() == {"ok": True}

    await ada.delete("/api/v1/me/consent/health")
    assert (await ada.get("/api/v1/_probe")).status_code == 403


# --- export -----------------------------------------------------------------------------------


async def test_export_contains_only_own_data(signed_in_client: SignedInClient) -> None:
    async def own_rows(db: AsyncSession) -> list[dict[str, Any]]:
        # A stand-in exporter that, like real ones, relies on row-level security for scoping.
        rows = await db.scalars(text("SELECT user_id::text FROM user_settings"))
        return [{"owner": owner} for owner in rows]

    export.register_exporter("plans", own_rows)
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    await ada.put(SETTINGS, json={**DEFAULT_SETTINGS, "units": "lb"})
    ada_id = (await ada.get("/api/v1/auth/me")).json()["id"]

    response = await ada.post("/api/v1/me/export")

    assert response.status_code == 200
    assert (
        response.headers["content-disposition"] == 'attachment; filename="gymtracker-export.json"'
    )
    body = response.json()
    assert set(body) == {
        "exported_at",
        "user",
        "settings",
        "custom_exercises",
        "plans",
        "sessions",
    }
    assert body["user"]["id"] == ada_id
    assert body["user"]["email"] == "ada@example.org"
    assert {"created_at", "terms_accepted_at", "health_consent_at"} <= set(body["user"])
    assert body["settings"]["units"] == "lb"
    assert body["plans"] == [{"owner": ada_id}]  # not Ben's row
    assert body["custom_exercises"] == body["sessions"] == []
    assert "ben@example.org" not in response.text
    assert "data_exported" in await _audit_actions()
    assert (await ben.post("/api/v1/me/export")).json()["user"]["email"] == "ben@example.org"


async def test_another_site_cannot_start_an_export(signed_in_client: SignedInClient) -> None:
    """The browser sends the cookie along, but only our own page has the CSRF token."""
    ada = await signed_in_client("ada@example.org")
    del ada.headers["X-CSRF-Token"]

    link = await ada.get("/api/v1/me/export")
    form = await ada.post("/api/v1/me/export")

    assert link.status_code == 405
    assert form.status_code == 403
    assert form.json()["error"]["code"] == "csrf_failed"
    assert "data_exported" not in await _audit_actions()


async def test_export_needs_sign_in(api: httpx2.AsyncClient) -> None:
    assert (await api.post("/api/v1/me/export")).status_code == 401


# --- account deletion -------------------------------------------------------------------------


async def _user_id_columns(engine: AsyncEngine) -> list[tuple[str, str]]:
    """Every (table, column) that points at a user: `user_id` or `actor_user_id`.

    Read from the schema, so a table added by a later task is covered automatically.
    """
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT table_name, column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND column_name IN ('user_id', 'actor_user_id') "
                "ORDER BY table_name"
            )
        )
        return [(row.table_name, row.column_name) for row in rows]


async def _count_rows(engine: AsyncEngine, table: str, column: str, user_id: str) -> int:
    async with engine.connect() as conn:
        # Names come from the schema above, never from a request.
        found = await conn.scalar(
            text(f"SELECT count(*) FROM {table} WHERE {column} = :id"),
            {"id": UUID(user_id)},
        )
    return int(found or 0)


async def test_delete_account_removes_everything(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    ada = await signed_in_client("ada@example.org")
    ben = await signed_in_client("ben@example.org")
    ada_id = (await ada.get("/api/v1/auth/me")).json()["id"]
    ben_id = (await ben.get("/api/v1/auth/me")).json()["id"]
    # A sign-in link that was asked for but never used must go too: it is keyed by email.
    await ada.post("/api/v1/auth/email/start", json={"email": "ada@example.org"})

    # The owner role is a superuser here, so it sees rows through FORCE ROW LEVEL SECURITY.
    # Without that, the zero counts below would prove nothing.
    async with owner_engine.connect() as conn:
        assert await conn.scalar(
            text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")
        )
    columns = await _user_id_columns(owner_engine)
    assert ("user_settings", "user_id") in columns
    assert ("auth_sessions", "user_id") in columns
    before = {pair: await _count_rows(owner_engine, *pair, ada_id) for pair in columns}
    assert before[("user_settings", "user_id")] == 1
    assert before[("auth_identities", "user_id")] == 1
    assert before[("auth_sessions", "user_id")] == 1
    ben_before = {pair: await _count_rows(owner_engine, *pair, ben_id) for pair in columns}

    response = await ada.request("DELETE", "/api/v1/me", json={"confirm_email": "Ada@Example.org"})

    assert response.status_code == 204
    assert response.headers["set-cookie"].startswith("gt_session=")
    assert "Max-Age=0" in response.headers["set-cookie"]
    for table, column in columns:
        assert await _count_rows(owner_engine, table, column, ada_id) == 0, (table, column)
    async with owner_engine.connect() as conn:
        assert (
            await conn.scalar(text("SELECT count(*) FROM users WHERE email = 'ada@example.org'"))
            == 0
        )
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM login_tokens WHERE email = 'ada@example.org'")
            )
            == 0
        )
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM login_tokens WHERE email = 'ben@example.org'")
            )
            == 1
        )
    assert ben_before == {pair: await _count_rows(owner_engine, *pair, ben_id) for pair in columns}
    assert (await ben.get("/api/v1/auth/me")).status_code == 200
    assert (await ada.get("/api/v1/auth/me")).status_code == 401

    async with system_db() as db:
        entry = (
            await db.scalars(select(AuditLog).where(AuditLog.action == "account_deleted"))
        ).one()
    assert entry.actor_user_id is None
    assert entry.meta is None
    assert entry.target is not None
    assert UUID(entry.target) not in (UUID(ada_id), UUID(ben_id))
    # No email in the log. ("ada" alone could turn up in a random id: a, d and a are hex.)
    assert "@" not in entry.target
    async with system_db() as db:
        assert await db.scalar(select(func.count()).select_from(User)) == 1


async def test_delete_requires_matching_email(signed_in_client: SignedInClient) -> None:
    ada = await signed_in_client("ada@example.org")

    wrong = await ada.request("DELETE", "/api/v1/me", json={"confirm_email": "ben@example.org"})

    assert wrong.status_code == 400
    assert wrong.json()["error"]["code"] == "confirm_mismatch"
    assert (await ada.get("/api/v1/auth/me")).status_code == 200
    assert "account_deleted" not in await _audit_actions()

    missing = await ada.request("DELETE", "/api/v1/me", json={})
    assert missing.status_code == 422


async def _audit_actions() -> list[str]:
    async with system_db() as db:
        return sorted(await db.scalars(select(AuditLog.action)))
