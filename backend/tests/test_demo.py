"""Demo accounts: invented history, private copies, expiry, limits and the guarded routes."""

import asyncio
import json
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from conftest import FakeClock
from gymtracker.audit.models import AuditLog
from gymtracker.auth.models import AuthSession, LoginToken
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.demo import service
from gymtracker.demo.generator import build_demo_history
from gymtracker.demo.service import cleanup_expired_demos, run_maintenance
from gymtracker.main import create_app
from gymtracker.users.models import User

DEMO = "/api/v1/demo"
SQUAT = "barbell_squat"
TODAY = date(2026, 12, 10)

pytestmark = pytest.mark.usefixtures("seeded_library")


def new_client(app: FastAPI, ip: str = "203.0.113.9") -> httpx2.AsyncClient:
    transport = httpx2.ASGITransport(app=app, client=(ip, 50000))
    return httpx2.AsyncClient(transport=transport, base_url="https://testserver")


async def start_demo(http: httpx2.AsyncClient) -> dict[str, Any]:
    response = await http.post(DEMO)
    assert response.status_code == 200, response.text
    me: dict[str, Any] = response.json()
    http.headers["X-CSRF-Token"] = me["csrf_token"]
    return me


# --- The generator ------------------------------------------------------------------------


def test_demo_history_is_deterministic() -> None:
    first = build_demo_history(today=TODAY, seed=7)
    again = build_demo_history(today=TODAY, seed=7)
    other = build_demo_history(today=TODAY, seed=8)

    assert first.model_dump() == again.model_dump()
    assert first.model_dump() != other.model_dump()


def test_demo_history_shape() -> None:
    data = build_demo_history(today=TODAY)

    assert data.plan.name == "Demo full-body plan"
    # 12 weeks x 3 sessions, about 90% of them attended; all in the past, none in the future.
    assert 30 <= len(data.sessions) <= 34
    days = [s.started_at.date() for s in data.sessions]
    assert min(days) >= TODAY - timedelta(weeks=12) and max(days) < TODAY
    assert len({s.id for s in data.sessions}) == len(data.sessions)
    assert len({s.id for s in data.sets}) == len(data.sets)
    assert {s.session_id for s in data.sets} <= {s.id for s in data.sessions}
    assert all(s.status == "finished" for s in data.sessions)
    # Sessions follow the plan's weekdays (Monday, Wednesday, Friday).
    weekdays = {w.id: w.weekday for w in data.plan.workouts}
    assert all(s.started_at.weekday() == weekdays[s.workout_id] for s in data.sessions)
    # Pain is occasional and mild.
    pains = [s.pain for s in data.sets if s.pain is not None]
    assert 0 < len(pains) < len(data.sets) / 10
    assert set(pains) <= {1, 2, 3}


def test_demo_session_times_match_predictions_within_15_percent() -> None:
    data = build_demo_history(today=TODAY)

    for session in data.sessions:
        assert session.ended_at is not None and session.predicted_s
        actual = (session.ended_at - session.started_at).total_seconds()
        assert 0.85 <= actual / session.predicted_s <= 1.15, session.workout_name


def test_demo_weights_follow_progression() -> None:
    data = build_demo_history(today=TODAY)
    squats = [s for s in data.sets if s.exercise_slug == SQUAT and s.kind == "working"]
    by_session: dict[Any, Any] = {}
    for performed in squats:
        assert performed.weight_kg is not None
        by_session[performed.session_id] = max(
            by_session.get(performed.session_id, 0), performed.weight_kg
        )
    ordered = [
        by_session[s.id]
        for s in sorted(data.sessions, key=lambda s: s.started_at)
        if s.id in by_session
    ]

    # Up over the 12 weeks, with plateaus and a lighter deload week on the way.
    assert max(ordered[-6:]) >= ordered[0] + 10


def test_demo_ids_belong_to_the_owner() -> None:
    mine, theirs = uuid4(), uuid4()
    a = build_demo_history(today=TODAY, owner=mine)
    b = build_demo_history(today=TODAY, owner=theirs)

    assert {s.id for s in a.sessions}.isdisjoint({s.id for s in b.sessions})
    assert {s.id for s in a.sets}.isdisjoint({s.id for s in b.sets})
    assert [s.exercise_slug for s in a.sets] == [s.exercise_slug for s in b.sets]


def test_demo_plan_matches_reference_fixture() -> None:
    """The packaged demo plan is a copy of the reference plan: only its name and the squat
    added to Day B and Day C may differ, so the two cannot drift apart unnoticed."""
    reference = json.loads(
        (Path(__file__).parents[2] / "fixtures" / "reference-plan.json").read_text("utf-8")
    )
    demo = json.loads(
        (Path(__file__).parents[1] / "src/gymtracker/demo/data/demo-plan.json").read_text("utf-8")
    )
    for day in demo["workouts"][1:]:  # Day B and Day C
        squats = [i for s in day["sections"] for i in s["items"] if i.get("exercise") == SQUAT]
        assert len(squats) == 1, day["name"]
        for section in day["sections"]:
            section["items"] = [i for i in section["items"] if i.get("exercise") != SQUAT]
    reference.pop("name")
    demo.pop("name")

    assert demo == reference


# --- The route ----------------------------------------------------------------------------


async def test_demo_signs_in_with_history(app: FastAPI, owner_engine: AsyncEngine) -> None:
    async with new_client(app) as http:
        me = await start_demo(http)
        assert me["is_demo"] is True
        assert me["email"].startswith("demo-") and me["email"].endswith("@demo.invalid")
        assert me["needs_terms"] is False and me["health_consent"] is True

        again = await http.get("/api/v1/auth/me")
        assert again.status_code == 200 and again.json()["id"] == me["id"]
        sessions = await http.get("/api/v1/sessions", params={"limit": 100})
        assert len(sessions.json()) >= 30
        today = await http.get("/api/v1/today")
        assert today.status_code == 200

    async with owner_engine.connect() as conn:  # sync learned the pace while seeding
        learned = (await conn.execute(text("SELECT count(*) FROM time_corrections"))).scalar_one()
    assert learned > 10

    async with system_db() as db:
        entries = (
            await db.scalars(select(AuditLog).where(AuditLog.action == "demo_created"))
        ).all()
    assert len(entries) == 1
    assert "demo" not in str(entries[0].meta or {}) and "invalid" not in str(entries[0].meta or {})


async def test_demo_creates_private_copy(app: FastAPI) -> None:
    async with new_client(app) as ada, new_client(app) as bob:
        ada_me = await start_demo(ada)
        bob_me = await start_demo(bob)
        assert ada_me["id"] != bob_me["id"]

        ada_ids = {
            s["id"] for s in (await ada.get("/api/v1/sessions", params={"limit": 100})).json()
        }
        bob_ids = {
            s["id"] for s in (await bob.get("/api/v1/sessions", params={"limit": 100})).json()
        }
        assert ada_ids and bob_ids and ada_ids.isdisjoint(bob_ids)

        theirs = next(iter(bob_ids))
        assert (await ada.get(f"/api/v1/sessions/{theirs}")).status_code == 404
        # Ada deleting her history leaves Bob's alone.
        mine = next(iter(ada_ids))
        assert (await ada.delete(f"/api/v1/sessions/{mine}")).status_code == 204
        after = await bob.get("/api/v1/sessions", params={"limit": 100})
        assert {s["id"] for s in after.json()} == bob_ids


async def test_demo_charts_have_points(app: FastAPI) -> None:
    async with new_client(app) as http:
        await start_demo(http)

        response = await http.get(f"/api/v1/progress/exercises/{SQUAT}")

    points = response.json()["points"]
    assert len(points) >= 30
    assert points[-1]["heaviest_kg"] is not None
    assert float(points[-1]["heaviest_kg"]) > float(points[0]["heaviest_kg"])


async def test_demo_cannot_export_or_withdraw_consent(app: FastAPI) -> None:
    async with new_client(app) as http:
        me = await start_demo(http)

        export = await http.post("/api/v1/me/export")
        withdraw = await http.delete("/api/v1/me/consent/health")
        deleted = await http.request("DELETE", "/api/v1/me", json={"confirm_email": me["email"]})

    assert export.status_code == 403 and export.json()["error"]["code"] == "not_in_demo"
    assert withdraw.status_code == 403 and withdraw.json()["error"]["code"] == "not_in_demo"
    assert deleted.status_code == 204  # leaving is always allowed


async def test_demo_has_answers_about_an_invented_person(
    settings: Settings, clock: FakeClock
) -> None:
    app = create_app(
        settings.model_copy(update={"agents_enabled": True}), now=clock, maintenance_interval_s=None
    )
    async with new_client(app) as http:
        await start_demo(http)
        about = (await http.get("/api/v1/me/about")).json()
        consent = await http.post("/api/v1/me/about/consent")
        limits = await http.put(
            "/api/v1/me/about", json={"topic": "limits", "text": "A knee.", "version": None}
        )

    topics = [answer["topic"] for answer in about["answers"]]
    assert topics == ["goal", "experience", "days", "place", "likes"]
    assert {answer["written_by"] for answer in about["answers"]} == {"you"}
    assert about["limits_consent"] is False
    assert consent.status_code == 403 and consent.json()["error"]["code"] == "not_in_demo"
    assert limits.json()["error"]["code"] == "limits_consent_required"


async def test_demo_rate_limited(app: FastAPI) -> None:
    async with new_client(app) as http:
        for _ in range(5):
            assert (await http.post(DEMO)).status_code == 200
        blocked = await http.post(DEMO)
    async with new_client(app, ip="203.0.113.77") as elsewhere:
        other = await elsewhere.post(DEMO)

    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0
    assert other.status_code == 200  # the limit is per address


async def test_demo_disabled_is_404(settings: Settings) -> None:
    app = create_app(
        settings.model_copy(update={"demo_enabled": False}), maintenance_interval_s=None
    )
    async with new_client(app) as http:
        response = await http.post(DEMO)

    assert response.status_code == 404


async def test_demo_busy_when_too_many_live_demos(settings: Settings, clock: FakeClock) -> None:
    app = create_app(
        settings.model_copy(update={"demo_max_live": 2}), now=clock, maintenance_interval_s=None
    )
    async with new_client(app, "203.0.113.1") as a, new_client(app, "203.0.113.2") as b:
        await start_demo(a)
        await start_demo(b)
        async with new_client(app, "203.0.113.3") as c:
            full = await c.post(DEMO)
            assert full.status_code == 503 and full.json()["error"]["code"] == "demo_busy"
            for _ in range(6):  # "busy" never spends the visitor's hourly demos (limit: 5)
                assert (await c.post(DEMO)).status_code == 503
            # Expired demos do not count: once they are due, there is room again.
            clock.advance(hours=25)
            assert (await c.post(DEMO)).status_code == 200


async def test_creation_lock_is_not_held_while_seeding(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Seeding takes over a second; other visitors must not queue behind it."""
    seed = service._seed_history
    free_during_seeding: list[bool] = []

    async def probe_then_seed(db: Any, user_id: Any, now: datetime) -> None:
        async with system_db() as other:  # another connection, like another request
            got = await other.scalar(
                select(func.pg_try_advisory_xact_lock(service.DEMO_CREATION_LOCK))
            )
        free_during_seeding.append(bool(got))
        await seed(db, user_id, now)

    monkeypatch.setattr(service, "_seed_history", probe_then_seed)
    async with new_client(app) as http:
        await start_demo(http)

    assert free_during_seeding == [True]


async def test_failed_seeding_leaves_no_demo_behind(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, owner_engine: AsyncEngine
) -> None:
    async def broken(*_: Any) -> None:
        raise RuntimeError("seeding broke")

    monkeypatch.setattr(service, "_seed_history", broken)
    async with new_client(app) as http:
        failed = await http.post(DEMO)

    assert failed.status_code == 500
    assert failed.json()["error"]["code"] == "internal_error"
    async with owner_engine.connect() as conn:
        for table in ("users", "user_settings", "auth_sessions", "plans", "workout_sessions"):
            count = (await conn.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table


# --- Expiry -------------------------------------------------------------------------------


async def test_demo_expires_and_is_deleted(
    app: FastAPI, clock: FakeClock, owner_engine: AsyncEngine
) -> None:
    async with new_client(app) as http:
        me = await start_demo(http)
    async with system_db() as db:
        expiry = await db.scalar(select(User.demo_expires_at).where(User.email == me["email"]))
    assert expiry == clock() + timedelta(hours=24)

    async with system_db() as db:
        assert await cleanup_expired_demos(db, clock()) == 0  # not due yet
    clock.advance(hours=24, minutes=1)
    async with system_db() as db:
        assert await cleanup_expired_demos(db, clock()) == 1

    async with owner_engine.connect() as conn:
        for table in (
            "users",
            "user_settings",
            "auth_identities",
            "auth_sessions",
            "plans",
            "plan_revisions",
            "workout_sessions",
            "performed_sets",
            "time_corrections",
            "about_answers",
        ):
            count = (await conn.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table


async def test_cleanup_keeps_real_users_and_live_demos(
    app: FastAPI, clock: FakeClock, make_user: Any
) -> None:
    real = await make_user("real@example.org")
    async with system_db() as db:
        real_row = await db.get_one(User, real.id)
        real_row.demo_expires_at = clock() - timedelta(days=1)  # not a demo: never touched
    async with new_client(app) as http:
        await start_demo(http)

    clock.advance(hours=23)
    async with system_db() as db:
        removed = await cleanup_expired_demos(db, clock())
        remaining = await db.scalar(select(func.count()).select_from(User))

    assert removed == 0 and remaining == 2


async def test_maintenance_prunes_expired_sign_in_rows(clock: FakeClock, make_user: Any) -> None:
    user = await make_user("ada@example.org")
    now = clock()
    async with system_db() as db:
        for name, expires in (
            ("old", now - timedelta(minutes=1)),
            ("new", now + timedelta(days=1)),
        ):
            db.add(
                AuthSession(
                    user_id=user.id,
                    token_hash=name.encode(),
                    csrf_token=name,
                    expires_at=expires,
                )
            )
            db.add(
                LoginToken(
                    token_hash=name.encode(), email=f"{name}@example.org", expires_at=expires
                )
            )

    async with system_db() as db:
        await run_maintenance(db, now)

    async with system_db() as db:
        assert list(await db.scalars(select(AuthSession.csrf_token))) == ["new"]
        assert list(await db.scalars(select(LoginToken.email))) == ["new@example.org"]


async def test_maintenance_loop_runs_at_startup_and_stops_cleanly(
    settings: Settings, clock: FakeClock
) -> None:
    app = create_app(settings, now=clock, maintenance_interval_s=0.05)
    async with app.router.lifespan_context(app):
        async with system_db() as db:
            db.add(
                User(
                    email="demo-old@demo.invalid",
                    is_demo=True,
                    demo_expires_at=clock() - timedelta(hours=1),
                )
            )
        for _ in range(100):  # the loop's next round removes it
            await asyncio.sleep(0.05)
            async with system_db() as db:
                if await db.scalar(select(func.count()).select_from(User)) == 0:
                    break
        else:
            pytest.fail("expired demo was not cleaned up")
        loop_task = app.state.maintenance_task
    assert loop_task.done()  # cancelled on shutdown, nothing left running


async def test_a_failing_round_does_not_kill_the_loop(
    settings: Settings, clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = 0

    async def flaky(_db: Any, _now: datetime) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("boom with an@email.example")

    monkeypatch.setattr("gymtracker.demo.service.run_maintenance", flaky)
    app = create_app(settings, now=clock, maintenance_interval_s=0.02)
    async with app.router.lifespan_context(app):
        for _ in range(100):
            await asyncio.sleep(0.02)
            if calls >= 2:
                break

    assert calls >= 2


async def test_demo_plan_was_followed_from_its_first_workout(
    app: FastAPI, owner_engine: AsyncEngine
) -> None:
    async with new_client(app) as http:
        await start_demo(http)
    async with owner_engine.connect() as conn:
        followed = (
            await conn.execute(text("SELECT followed_since FROM plans WHERE is_active"))
        ).scalar_one()
        first = (
            await conn.execute(text("SELECT min(started_at) FROM workout_sessions"))
        ).scalar_one()
    assert followed == first
