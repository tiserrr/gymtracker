"""Plans over the API: revisions with actor and reason, stale edits, undo, activation, isolation."""

import asyncio
import json
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.orm import SessionTransaction

from conftest import FakeClock, SignedInClient
from gymtracker.plans.document import PlanDocument
from gymtracker.training.volume import ExerciseInfo, weekly_sets_by_muscle

REFERENCE = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "reference-plan.json").read_text("utf-8")
)
PLANS = "/api/v1/plans"

MONDAY, _, FRIDAY = REFERENCE["workouts"]
MONDAY_SQUAT = MONDAY["sections"][1]["items"][0]  # three sets, 150 s rest
FRIDAY_LEG_PRESS = FRIDAY["sections"][1]["items"][0]  # three sets, 120 s rest


def set_in(document: dict[str, Any], set_id: str) -> dict[str, Any]:
    for workout in document["workouts"]:
        for section in workout["sections"]:
            for item in section["items"]:
                for prescription in item.get("sets", []):
                    if prescription["id"] == set_id:
                        return dict(prescription)
    raise AssertionError(f"no set {set_id}")


def rest_update(set_id: str, rest_s: int) -> dict[str, Any]:
    return {"op": "update", "id": set_id, "fields": {"rest_s": rest_s}}


async def create(http: httpx2.AsyncClient, document: dict[str, Any] = REFERENCE) -> dict[str, Any]:
    response = await http.post(PLANS, json={"document": document})
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def patch(
    http: httpx2.AsyncClient, plan: dict[str, Any], ops: list[dict[str, Any]], **extra: Any
) -> dict[str, Any]:
    response = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": ops, **extra},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def revisions(http: httpx2.AsyncClient, plan_id: str) -> list[dict[str, Any]]:
    response = await http.get(f"{PLANS}/{plan_id}/revisions")
    assert response.status_code == 200, response.text
    body: list[dict[str, Any]] = response.json()
    return body


async def undo(
    http: httpx2.AsyncClient, plan_id: str, revision_id: str, mode: str
) -> dict[str, Any]:
    response = await http.post(
        f"{PLANS}/{plan_id}/revisions/{revision_id}/undo", json={"mode": mode}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def test_create_and_get_plan(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    assert plan["document"] == REFERENCE
    prediction = plan["prediction"]
    assert set(prediction["workouts"]) == {w["id"] for w in REFERENCE["workouts"]}
    assert all(w["total_s"] > 0 for w in prediction["workouts"].values())
    assert prediction["week_total_s"] == sum(w["total_s"] for w in prediction["workouts"].values())
    assert plan["is_active"] is False
    fetched = (await http.get(f"{PLANS}/{plan['id']}")).json()
    assert fetched == plan
    assert [p["id"] for p in (await http.get(PLANS)).json()] == [plan["id"]]
    [first] = await revisions(http, plan["id"])
    assert (first["number"], first["actor_kind"], first["actor_label"]) == (1, "user", "You")


async def test_sets_by_muscle_comes_from_the_library(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine, seeded_library: None
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    async with owner_engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT slug, primary_muscles, secondary_muscles FROM exercises")
        )
        library = {slug: ExerciseInfo(primary, secondary) for slug, primary, secondary in rows}
    expected = weekly_sets_by_muscle(PlanDocument.model_validate(REFERENCE), library)
    assert expected  # the seeded library knows the reference plan's exercises
    assert plan["prediction"]["sets_by_muscle"] == expected


async def test_settings_change_the_prediction(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    items = sum(len(section["items"]) for w in REFERENCE["workouts"] for section in w["sections"])
    settings = (await http.get("/api/v1/me/settings")).json()
    assert settings["default_setup_s"] == 60  # the default the prediction used so far
    changed = {**settings, "default_setup_s": 0}
    assert (await http.put("/api/v1/me/settings", json=changed)).status_code == 200
    no_setup = (await http.get(f"{PLANS}/{plan['id']}")).json()["prediction"]
    assert no_setup["week_total_s"] == plan["prediction"]["week_total_s"] - 60 * items
    slower = {**changed, "default_seconds_per_rep": 6}
    assert (await http.put("/api/v1/me/settings", json=slower)).status_code == 200
    slow = (await http.get(f"{PLANS}/{plan['id']}")).json()["prediction"]
    assert slow["week_total_s"] > no_setup["week_total_s"]


async def test_patch_updates_the_prediction(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    before = plan["prediction"]["workouts"][MONDAY["id"]]["total_s"]
    changed = await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 300)])
    after = changed["prediction"]["workouts"][MONDAY["id"]]["total_s"]
    assert after == before + (300 - MONDAY_SQUAT["sets"][0]["rest_s"])


async def test_import_validates_the_document(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    imported = await http.post(f"{PLANS}/import", json={"document": REFERENCE})
    assert imported.status_code == 201
    assert imported.json()["document"] == REFERENCE
    broken = {**REFERENCE, "schedule": "sometimes"}
    refused = await http.post(f"{PLANS}/import", json={"document": broken})
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "invalid_input"


async def test_patch_creates_revision_with_actor_and_reason(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    changed = await patch(http, plan, [rest_update(set_id, 90)], reason="Shorter rests")
    assert changed["revision_id"] != plan["revision_id"]
    assert set_in(changed["document"], set_id)["rest_s"] == 90

    history = await revisions(http, plan["id"])
    assert [r["number"] for r in history] == [1, 2]
    latest = history[-1]
    assert latest["id"] == changed["revision_id"]
    assert (latest["actor_kind"], latest["actor_label"]) == ("user", "You")
    assert latest["reason"] == "Shorter rests"
    assert latest["undoes_revision_id"] is None


async def test_revisions_list_what_each_change_touched(
    signed_in_client: SignedInClient,
) -> None:
    """The history can name what changed ("You changed Barbell Squat in Day A")."""
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    await patch(http, plan, [rest_update(set_id, 90)])

    first, latest = await revisions(http, plan["id"])
    assert first["touched_ids"] == []
    assert latest["touched_ids"] == [set_id]


async def test_invalid_op_is_rejected_with_its_code(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    response = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={
            "base_revision_id": plan["revision_id"],
            "ops": [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90), {"op": "delete", "id": "x"}],
        },
    )
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "unknown_id", "detail": {"op_index": 1}}
    assert len(await revisions(http, plan["id"])) == 1


async def test_stale_base_revision_409(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    await patch(http, plan, [rest_update(set_id, 90)])
    stale = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": [rest_update(set_id, 60)]},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "plan_changed"


async def test_a_change_sent_again_with_its_revision_id_is_made_once(
    signed_in_client: SignedInClient,
) -> None:
    """The app sends a change again when its answer was lost: it must not be made twice, and the
    answer must say that it was saved, also when another device changed the plan since."""
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    mine = str(uuid4())
    copy = {"id": "copied-section", "name": "Copy", "items": []}
    change = {
        "base_revision_id": plan["revision_id"],
        "ops": [{"op": "insert", "parent_id": MONDAY["id"], "index": 0, "entity": copy}],
        "revision_id": mine,
    }
    url = f"{PLANS}/{plan['id']}"
    first = await http.patch(url, json=change)
    assert first.json()["revision_id"] == mine

    again = await http.patch(url, json=change)
    assert again.status_code == 200, again.text
    assert again.json() == first.json()

    theirs = await patch(http, first.json(), [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    late = await http.patch(url, json=change)
    assert late.status_code == 200, late.text
    assert late.json()["revision_id"] == theirs["revision_id"]  # the plan as it is now
    assert [r["id"] for r in await revisions(http, plan["id"])] == [
        plan["revision_id"],
        mine,
        theirs["revision_id"],
    ]


async def test_a_change_sent_twice_at_once_is_made_once(signed_in_client: SignedInClient) -> None:
    """The first copy can still be worked on when the second arrives."""
    first_tab = await signed_in_client("a@example.org")
    second_tab = await signed_in_client("a@example.org")
    plan = await create(first_tab)
    for made in range(2, 7):
        change = {
            "base_revision_id": plan["revision_id"],
            "ops": [rest_update(MONDAY_SQUAT["sets"][0]["id"], 60 + made)],
            "revision_id": str(uuid4()),
        }
        answers = await asyncio.gather(
            *(
                tab.patch(f"{PLANS}/{plan['id']}", json=change)
                for tab in [first_tab, second_tab] * 2
            )
        )
        assert [r.status_code for r in answers] == [200] * 4
        plan = answers[0].json()
        assert plan["revision_id"] == change["revision_id"]
        assert len(await revisions(first_tab, plan["id"])) == made


async def test_a_change_that_never_arrived_is_refused_on_an_old_plan(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    theirs = await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    response = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={
            "base_revision_id": plan["revision_id"],
            "ops": [rest_update(MONDAY_SQUAT["sets"][0]["id"], 60)],
            "revision_id": str(uuid4()),
        },
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "plan_changed"
    assert len(await revisions(http, theirs["id"])) == 2


async def test_an_undo_sent_again_with_its_revision_id_is_made_once(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    rev2 = await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    url = f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/undo"
    body = {"mode": "only_this", "revision_id": str(uuid4())}
    first = await http.post(url, json=body)
    assert first.json()["revision_id"] == body["revision_id"]

    again = await http.post(url, json=body)

    assert again.status_code == 200, again.text  # not "nothing_to_undo"
    assert again.json() == first.json()
    assert len(await revisions(http, plan["id"])) == 3
    async with owner_engine.connect() as conn:
        reverted = await conn.scalar(
            text("SELECT count(*) FROM audit_log WHERE action = 'plan_reverted'")
        )
    assert reverted == 1


async def test_a_revision_id_of_another_plan_is_refused(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    first, second = await create(http), await create(http)
    response = await http.patch(
        f"{PLANS}/{second['id']}",
        json={
            "base_revision_id": second["revision_id"],
            "ops": [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)],
            "revision_id": first["revision_id"],
        },
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "revision_id_taken"
    assert len(await revisions(http, second["id"])) == 1


async def test_undo_only_this_keeps_later_change(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    friday_set = FRIDAY_LEG_PRESS["sets"][0]["id"]
    monday_last_set = MONDAY_SQUAT["sets"][2]["id"]
    rev2 = await patch(http, plan, [rest_update(friday_set, 60)])
    rev3 = await patch(http, rev2, [{"op": "delete", "id": monday_last_set}])

    undone = await undo(http, plan["id"], rev2["revision_id"], "only_this")

    assert set_in(undone["document"], friday_set)["rest_s"] == 120  # back as before rev 2
    monday_sets = undone["document"]["workouts"][0]["sections"][1]["items"][0]["sets"]
    assert monday_last_set not in [s["id"] for s in monday_sets]  # rev 3 kept
    history = await revisions(http, plan["id"])
    assert [r["number"] for r in history] == [1, 2, 3, 4]
    assert history[-1]["undoes_revision_id"] == rev2["revision_id"]
    assert history[-1]["id"] == undone["revision_id"] != rev3["revision_id"]


async def test_undo_conflict_keeps_newer_field(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    rev2 = await patch(
        http, plan, [{"op": "update", "id": set_id, "fields": {"rest_s": 90, "weight_kg": "70"}}]
    )
    rev3 = await patch(http, rev2, [rest_update(set_id, 120)])

    conflicts = await http.get(f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/conflicts")
    assert conflicts.status_code == 200
    assert conflicts.json() == [set_id]

    undone = await undo(http, plan["id"], rev2["revision_id"], "only_this")
    assert set_in(undone["document"], set_id)["rest_s"] == 120  # the newer value stays
    assert set_in(undone["document"], set_id)["weight_kg"] == MONDAY_SQUAT["sets"][0]["weight_kg"]
    assert undone["revision_id"] != rev3["revision_id"]

    async with owner_engine.connect() as conn:
        audit = (
            await conn.execute(text("SELECT action, target, meta FROM audit_log ORDER BY at"))
        ).all()
    reverted = [row for row in audit if row.action == "plan_reverted"]
    assert [row.meta for row in reverted] == [{"plan_id": plan["id"], "revision": "2"}]


async def test_undo_with_nothing_left_to_undo_is_refused(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    rev2 = await patch(http, plan, [rest_update(set_id, 90)])
    rev3 = await patch(http, rev2, [rest_update(set_id, 120)])
    response = await http.post(
        f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/undo", json={"mode": "only_this"}
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "nothing_to_undo"
    current = (await http.get(f"{PLANS}/{plan['id']}")).json()
    assert current["revision_id"] == rev3["revision_id"]
    assert set_in(current["document"], set_id)["rest_s"] == 120
    conflicts = await http.get(f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/conflicts")
    assert conflicts.json() == [set_id]  # why there was nothing to undo


async def test_undo_insert_keeps_later_work_and_reports_conflict(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    section = {"id": "new-section", "name": "Extra", "items": []}
    rev2 = await patch(
        http,
        plan,
        [{"op": "insert", "parent_id": MONDAY["id"], "index": 0, "entity": section}],
    )
    rev3 = await patch(
        http,
        rev2,
        [{"op": "move", "id": MONDAY_SQUAT["id"], "parent_id": "new-section", "index": 0}],
    )
    conflicts = await http.get(f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/conflicts")
    assert conflicts.json() == ["new-section"]
    refused = await http.post(
        f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/undo", json={"mode": "only_this"}
    )
    assert refused.json()["error"]["code"] == "nothing_to_undo"  # the section holds later work
    current = (await http.get(f"{PLANS}/{plan['id']}")).json()
    assert current["revision_id"] == rev3["revision_id"]
    assert current["document"]["workouts"][0]["sections"][0]["items"][0]["id"] == MONDAY_SQUAT["id"]


async def test_a_pair_changed_since_is_never_there_twice(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    section = MONDAY["sections"][1]
    split = [
        {
            "op": "insert",
            "parent_id": section["id"],
            "index": 1 + n,
            "entity": {
                **MONDAY_SQUAT,
                "id": f"split-{n}",
                "sets": [{**MONDAY_SQUAT["sets"][0], "id": f"s-{n}"}],
            },
        }
        for n in range(2)
    ]
    rev2 = await patch(http, plan, [*split, {"op": "delete", "id": section["items"][1]["id"]}])
    rev3 = await patch(http, rev2, [rest_update("s-0", 30)])

    refused = await http.post(
        f"{PLANS}/{plan['id']}/revisions/{rev2['revision_id']}/undo", json={"mode": "only_this"}
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "nothing_to_undo"

    # The plan as it was before the split can still be had whole.
    await undo(http, plan["id"], rev3["revision_id"], "only_this")
    current = (await http.get(f"{PLANS}/{plan['id']}")).json()
    assert set_in(current["document"], "s-0")["rest_s"] == MONDAY_SQUAT["sets"][0]["rest_s"]
    restored = await undo(http, plan["id"], rev2["revision_id"], "restore_before")
    assert restored["document"] == REFERENCE


async def test_restore_before_returns_snapshot(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    set_id = MONDAY_SQUAT["sets"][0]["id"]
    rev2 = await patch(http, plan, [rest_update(set_id, 90)])
    rev3 = await patch(http, rev2, [{"op": "update", "id": "plan", "fields": {"name": "New"}}])
    await patch(http, rev3, [{"op": "delete", "id": FRIDAY["id"]}])

    restored = await undo(http, plan["id"], rev3["revision_id"], "restore_before")
    assert restored["document"] == rev2["document"]  # the snapshot of revision 2

    # The restore is a revision like any other, so it can be undone too.
    again = await undo(http, plan["id"], restored["revision_id"], "only_this")
    assert again["document"]["name"] == "New"
    assert [w["id"] for w in again["document"]["workouts"]] == [
        w["id"] for w in REFERENCE["workouts"][:2]
    ]


async def test_undo_of_the_first_revision_is_refused(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    for mode in ("only_this", "restore_before"):
        response = await http.post(
            f"{PLANS}/{plan['id']}/revisions/{plan['revision_id']}/undo", json={"mode": mode}
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "cannot_undo_creation"


async def test_one_active_plan(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    first, second = await create(http), await create(http)
    assert (await http.post(f"{PLANS}/{first['id']}/activate")).json()["is_active"] is True
    assert (await http.post(f"{PLANS}/{second['id']}/activate")).json()["is_active"] is True
    listed = {p["id"]: p["is_active"] for p in (await http.get(PLANS)).json()}
    assert listed == {first["id"]: False, second["id"]: True}

    # Another user's active plan is unaffected.
    other = await signed_in_client("b@example.org")
    theirs = await create(other)
    await other.post(f"{PLANS}/{theirs['id']}/activate")
    assert (await http.get(f"{PLANS}/{second['id']}")).json()["is_active"] is True


async def test_concurrent_activations_leave_one_active_plan(
    signed_in_client: SignedInClient,
) -> None:
    first_tab = await signed_in_client("a@example.org")
    second_tab = await signed_in_client("a@example.org")
    plans = [await create(first_tab) for _ in range(4)]
    for _ in range(5):
        responses = await asyncio.gather(
            *(
                tab.post(f"{PLANS}/{plan['id']}/activate")
                for tab, plan in zip([first_tab, second_tab] * 2, plans, strict=True)
            )
        )
        assert [r.status_code for r in responses] == [200] * len(plans)
        listed = (await first_tab.get(PLANS)).json()
        assert sum(p["is_active"] for p in listed) == 1


async def test_archive_hides_plan_from_list(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    await http.post(f"{PLANS}/{plan['id']}/activate")
    assert (await http.delete(f"{PLANS}/{plan['id']}")).status_code == 204
    assert (await http.get(PLANS)).json() == []
    archived = await http.get(f"{PLANS}/{plan['id']}")
    assert archived.json()["is_active"] is False  # history stays readable
    refused = await http.patch(
        f"{PLANS}/{plan['id']}",
        json={"base_revision_id": plan["revision_id"], "ops": [rest_update("x", 1)]},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "plan_archived"


async def test_plan_invisible_to_other_user(signed_in_client: SignedInClient) -> None:
    owner = await signed_in_client("a@example.org")
    plan = await create(owner)
    rev2 = await patch(owner, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    stranger = await signed_in_client("b@example.org")
    base = f"{PLANS}/{plan['id']}"
    revision = f"{base}/revisions/{rev2['revision_id']}"

    attempts = [
        await stranger.get(base),
        await stranger.patch(
            base, json={"base_revision_id": rev2["revision_id"], "ops": [rest_update("x", 1)]}
        ),
        await stranger.post(f"{base}/activate"),
        await stranger.delete(base),
        await stranger.get(f"{base}/revisions"),
        await stranger.get(f"{revision}/conflicts"),
        await stranger.post(f"{revision}/undo", json={"mode": "only_this"}),
    ]
    assert [r.status_code for r in attempts] == [404] * len(attempts)
    assert (await stranger.get(PLANS)).json() == []

    # The owner's plan is untouched.
    mine = (await owner.get(base)).json()
    assert mine["revision_id"] == rev2["revision_id"]
    assert mine["is_active"] is False


async def test_revision_of_another_plan_is_not_found(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    first, second = await create(http), await create(http)
    rev2 = await patch(http, second, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    response = await http.post(
        f"{PLANS}/{first['id']}/revisions/{rev2['revision_id']}/undo", json={"mode": "only_this"}
    )
    assert response.status_code == 404


async def test_export_includes_plans_with_revisions(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 90)])
    await create(await signed_in_client("b@example.org"))  # someone else's plan stays out
    exported = (await http.get("/api/v1/me/export")).json()["plans"]
    assert [p["id"] for p in exported] == [plan["id"]]
    assert [r["number"] for r in exported[0]["revisions"]] == [1, 2]
    assert exported[0]["revisions"][0]["snapshot"] == REFERENCE


async def test_account_deletion_removes_plans(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    await http.post(f"{PLANS}/{plan['id']}/activate")
    deleted = await http.request("DELETE", "/api/v1/me", json={"confirm_email": "a@example.org"})
    assert deleted.status_code == 204
    async with owner_engine.connect() as conn:
        left = await conn.scalar(
            text("SELECT (SELECT count(*) FROM plans) + (SELECT count(*) FROM plan_revisions)")
        )
    assert left == 0


async def followed_since(http: httpx2.AsyncClient, plan_id: str) -> datetime | None:
    exported = (await http.get("/api/v1/me/export")).json()["plans"]
    stamp: str | None = next(p["followed_since"] for p in exported if p["id"] == plan_id)
    return None if stamp is None else datetime.fromisoformat(stamp)


async def test_activate_stamps_the_day_once(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    assert await followed_since(http, plan["id"]) is None  # never followed yet
    started = clock.current
    await http.post(f"{PLANS}/{plan['id']}/activate")
    clock.advance(days=3)
    await http.post(f"{PLANS}/{plan['id']}/activate")  # already active: the day stays
    assert await followed_since(http, plan["id"]) == started


async def test_coming_back_to_a_plan_starts_again(
    signed_in_client: SignedInClient, clock: FakeClock
) -> None:
    http = await signed_in_client("a@example.org")
    first, second = await create(http), await create(http)
    await http.post(f"{PLANS}/{first['id']}/activate")
    clock.advance(days=7)
    await http.post(f"{PLANS}/{second['id']}/activate")
    clock.advance(days=7)
    await http.post(f"{PLANS}/{first['id']}/activate")
    back = clock.current
    assert await followed_since(http, first["id"]) == back
    assert await followed_since(http, second["id"]) is not None


async def test_export_has_followed_since(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    exported = (await http.get("/api/v1/me/export")).json()["plans"]
    assert exported[0]["id"] == plan["id"] and exported[0]["followed_since"] is None


async def test_a_new_plan_is_saved_before_the_answer_is_sent(
    signed_in_client: SignedInClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The app imports a plan and activates it at once: the second request must find it, so the
    transaction commits before the answer starts, not after it was sent."""
    ada = await signed_in_client("ada@example.org")
    events: list[str] = []
    commit = SessionTransaction.commit

    def recording_commit(self: SessionTransaction, *args: Any, **kwargs: Any) -> Any:
        events.append("commit")
        return commit(self, *args, **kwargs)

    async def recording_app(scope: Any, receive: Any, send: Any) -> None:
        async def recording_send(message: Any) -> None:
            events.append(message["type"])
            await send(message)

        await app(scope, receive, recording_send)

    monkeypatch.setattr(SessionTransaction, "commit", recording_commit)
    transport = httpx2.ASGITransport(app=recording_app, client=("203.0.113.9", 50000))
    async with httpx2.AsyncClient(
        transport=transport, base_url="https://testserver", cookies=ada.cookies, headers=ada.headers
    ) as http:
        imported = await http.post(f"{PLANS}/import", json={"document": REFERENCE})

    assert imported.status_code == 201
    answer = events.index("http.response.start")
    assert "commit" in events[:answer]
    assert "commit" not in events[answer:], events


# --- What changed, and what an agent changed ----------------------------------------------------


async def by_an_agent(owner_engine: AsyncEngine, *numbers: int) -> None:
    """Those revisions, as if an agent had made them."""
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE plan_revisions SET actor_kind = 'agent', actor_label = 'Helper' "
                "WHERE number = ANY(:numbers)"
            ),
            {"numbers": list(numbers)},
        )


async def unseen(http: httpx2.AsyncClient, plan_id: str) -> list[int]:
    response = await http.get(f"{PLANS}/{plan_id}/unseen-agent-changes")
    assert response.status_code == 200, response.text
    return [revision["number"] for revision in response.json()]


async def test_history_says_what_each_change_did(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    changed = await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], 300)])
    await undo(http, plan["id"], changed["revision_id"], "restore_before")

    first, change, undone = await revisions(http, plan["id"])

    was = MONDAY_SQUAT["sets"][0]["rest_s"]
    line = {"key": "rest", "workout": MONDAY["name"], "exercises": [MONDAY_SQUAT["exercise"]]}
    assert first["summary"] == []
    assert change["summary"] == [line | {"values": {"from": [was], "to": [300], "sets": [1]}}]
    assert undone["summary"] == [line | {"values": {"from": [300], "to": [was], "sets": [1]}}]


async def test_the_one_that_was_moved_is_named(signed_in_client: SignedInClient) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    ids = [workout["id"] for workout in REFERENCE["workouts"]]

    await patch(http, plan, [{"op": "move", "id": ids[1], "parent_id": "plan", "index": 0}])
    changed = await patch(
        http,
        (await http.get(f"{PLANS}/{plan['id']}")).json(),
        [{"op": "move", "id": ids[1], "parent_id": "plan", "index": 1}],
    )

    names = [r["summary"][0]["workout"] for r in (await revisions(http, plan["id"]))[1:]]
    assert names == [REFERENCE["workouts"][1]["name"]] * 2
    assert changed["document"] == REFERENCE


async def test_a_change_from_before_lines_were_kept(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    async with owner_engine.begin() as conn:
        await conn.execute(text("UPDATE plan_revisions SET summary = NULL"))

    assert (await revisions(http, plan["id"]))[0]["summary"] is None


async def test_unseen_changes_are_the_agents_only(
    signed_in_client: SignedInClient, owner_engine: AsyncEngine, clock: FakeClock
) -> None:
    http = await signed_in_client("a@example.org")
    plan = await create(http)
    other = await create(http)
    for rest in (30, 40, 50, 60):
        plan = await patch(http, plan, [rest_update(MONDAY_SQUAT["sets"][0]["id"], rest)])
    assert await unseen(http, plan["id"]) == []

    await by_an_agent(owner_engine, 2, 3, 5)

    assert await unseen(http, plan["id"]) == [5, 3, 2]
    assert await unseen(http, other["id"]) == []
    third = (await revisions(http, plan["id"]))[2]
    seen = f"{PLANS}/{plan['id']}/revisions/{third['id']}/seen"
    assert (await http.post(seen)).status_code == 204
    assert await unseen(http, plan["id"]) == [5, 2]
    first_seen = clock()
    clock.advance(minutes=5)
    assert (await http.post(seen)).status_code == 204  # again: nothing changes
    exported = (await http.get("/api/v1/me/export")).json()["plans"]
    [kept] = [p for p in exported if p["id"] == plan["id"]]
    times = [revision["seen_at"] for revision in kept["revisions"]]
    assert [t is not None for t in times] == [False, False, True, False, False]
    assert datetime.fromisoformat(times[2]) == first_seen


async def test_seen_needs_the_csrf_token_and_a_revision_of_that_plan(
    signed_in_client: SignedInClient,
) -> None:
    http = await signed_in_client("a@example.org")
    plan, other = await create(http), await create(http)

    wrong_plan = await http.post(f"{PLANS}/{other['id']}/revisions/{plan['revision_id']}/seen")
    del http.headers["X-CSRF-Token"]
    no_token = await http.post(f"{PLANS}/{plan['id']}/revisions/{plan['revision_id']}/seen")

    assert wrong_plan.status_code == 404
    assert wrong_plan.json()["error"]["code"] == "revision_not_found"
    assert (no_token.status_code, no_token.json()["error"]["code"]) == (403, "csrf_failed")
