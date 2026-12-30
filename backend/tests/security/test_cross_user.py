"""One user tries to read or change another user's data through the API (spec §11).

User A owns a plan (with a revision), a finished session and a custom exercise. User B then
calls every authenticated route that takes an id with A's ids. The answer must be 404 (never
403, which would confirm the id exists, and never 200), and A's data must be unchanged.

The cases come from the route inventory, so a new route is covered as soon as it is mounted:
a route with a new kind of path id fails until `owner_ids` names A's value for it, and a route
that takes a body fails until `BODIES` has a well-formed one (otherwise B would be stopped by
validation, which proves nothing about ownership).
"""

import json
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx2
import pytest
from test_route_inventory import AUTHENTICATED, ApiRoute

from conftest import SignedInClient, refusals
from gymtracker.about.service import AnswerIn, Topic, save_from_agent, save_own
from gymtracker.config import Settings
from gymtracker.db.engine import user_db
from gymtracker.mcp_server.activity import AgentActivity
from oauth_support import registered_agent
from workouts_support import (
    MONDAY,
    SQUAT,
    create_plan,
    log_session,
    plan_document,
    prepare,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"agents_enabled": True})


PAST = MONDAY - timedelta(days=28)  # in November; the clock says 10 December

CUSTOM_NAME = "Owner Only Sled Pull"
OWNER_GOAL = "Owner only: ten pull-ups by summer."
CUSTOM_EXERCISE: dict[str, Any] = {
    "name": CUSTOM_NAME,
    "equipment": "other",
    "body_region": "lower",
    "measure": "weight_reps",
    "primary_muscles": ["quadriceps"],
}

WITH_PATH_ID = [route for route in AUTHENTICATED if route.path_params]
# Listing routes: B is answered with B's own rows; nothing of A's may appear.
LISTINGS = [route for route in AUTHENTICATED if route.method == "GET" and not route.path_params]
# Writes that name no other resource: they act on the caller's own account, so there is no
# other user's id to try. Reviewed by hand; a new route must be added here deliberately.
CALLER_SCOPED_WRITES = {
    ("POST", "/api/v1/auth/logout"),
    ("POST", "/api/v1/auth/logout-others"),  # `test_nobody_signs_another_user_out`
    ("POST", "/api/v1/me/export"),  # `test_an_export_holds_only_the_callers_data`
    ("PUT", "/api/v1/me/settings"),
    ("POST", "/api/v1/me/terms"),
    ("POST", "/api/v1/me/consent/health"),
    ("DELETE", "/api/v1/me/consent/health"),
    ("POST", "/api/v1/me/about/consent"),
    ("DELETE", "/api/v1/me/about/consent"),
    ("DELETE", "/api/v1/me/about"),
    ("DELETE", "/api/v1/me"),
    ("POST", "/api/v1/plans"),
    ("POST", "/api/v1/plans/import"),
    ("POST", "/api/v1/exercises"),
}
# Writes that carry ids in the body: covered by the dedicated tests at the end of this file.
WRITES_WITH_IDS_IN_BODY = {
    ("POST", "/api/v1/workouts/prepare"),
    ("POST", "/api/v1/sync"),
    ("PUT", "/api/v1/me/about"),
    ("POST", "/api/v1/me/about/put-back"),
    ("POST", "/api/v1/me/about/seen"),
}


@dataclass
class Owner:
    """User A and what they own."""

    http: httpx2.AsyncClient
    ids: dict[str, str]  # path parameter name -> A's value
    plan: dict[str, Any]

    async def snapshot(self) -> list[Any]:
        """Everything A can see of their own data, to compare before and after B's calls."""
        ids = self.ids
        paths = [
            f"/api/v1/plans/{ids['plan_id']}",
            f"/api/v1/plans/{ids['plan_id']}/revisions",
            f"/api/v1/sessions/{ids['session_id']}",
            f"/api/v1/sessions/{ids['session_id']}/summary",
            f"/api/v1/exercises/{ids['slug']}",
            f"/api/v1/progress/exercises/{ids['slug']}",
            "/api/v1/plans",
            "/api/v1/sessions",
            f"/api/v1/progress/months/{ids['month']}",
            f"/api/v1/oauth/requests/{ids['request_id']}",
            "/api/v1/agents/connections",
            f"/api/v1/agents/activity?connection_id={ids['connection_id']}",
            "/api/v1/me/about",
        ]
        answers = []
        for path in paths:
            response = await self.http.get(path)
            assert response.status_code == 200, (path, response.text)
            answers.append(response.json())
        return answers

    def markers(self) -> list[str]:
        """Strings that only A's data contains. The month is not one: B has dates of its own."""
        ids = [value for name, value in self.ids.items() if name != "month"]
        return [*ids, CUSTOM_NAME, OWNER_GOAL, "owner@example.org"]


@pytest.fixture
async def owner(signed_in_client: SignedInClient, api: httpx2.AsyncClient) -> Owner:
    http = await signed_in_client("owner@example.org")
    exercise = await http.post("/api/v1/exercises", json=CUSTOM_EXERCISE)
    assert exercise.status_code == 201, exercise.text
    slug = exercise.json()["slug"]

    plan = await create_plan(http, plan_document(name="Owner plan"))
    # A month that is over, so it has a page that B could ask for. The MONDAY workout stays in
    # this week, where `/today` lists it.
    await log_session(http, plan, PAST, [("50", 8)])
    session_id = await log_session(http, plan, MONDAY, [("60", 8), ("60", 8)])
    # One set of the custom exercise, so A has progress history for it too.
    await sync(
        http,
        sets=[
            set_payload(
                session_id,
                slug=slug,
                item_id="a-row",
                index=5,
                started_at=MONDAY + timedelta(minutes=40),
            )
        ],
    )
    # One agent is in, and has done something.
    await (await registered_agent(api)).connect(http)
    [connection] = (await http.get("/api/v1/agents/connections")).json()["connections"]
    user_id = UUID((await http.get("/api/v1/auth/me")).json()["id"])
    async with user_db(user_id) as db:
        db.add(
            AgentActivity(
                user_id=user_id,
                connection_id=UUID(connection["id"]),
                tool="get_plan",
                at=MONDAY,
                ok=True,
            )
        )
    # Another asks to be let in. The request is A's once A has opened it.
    request_id = await (await registered_agent(api)).ask()
    assert (await http.get(f"/api/v1/oauth/requests/{request_id}")).status_code == 200
    # An answer of A's own that an agent has replaced: new to A, and with one to put back.
    own = AnswerIn(topic=Topic.goal, text="Owner only: get stronger.", version=None)
    async with user_db(user_id) as db:
        version = (await save_own(db, user_id, own, MONDAY)).version
        newer = AnswerIn(topic=Topic.goal, text=OWNER_GOAL, version=version)
        await save_from_agent(db, user_id, "Claude", [newer], MONDAY)
    ids = {
        "plan_id": plan["id"],
        "revision_id": plan["revision_id"],
        "session_id": session_id,
        "slug": slug,
        "month": f"{PAST:%Y-%m}",
        "request_id": request_id,
        "connection_id": connection["id"],
    }
    return Owner(http=http, ids=ids, plan=plan)


@pytest.fixture
async def intruder(signed_in_client: SignedInClient) -> httpx2.AsyncClient:
    return await signed_in_client("intruder@example.org")


def bodies(owner: Owner) -> dict[tuple[str, str], dict[str, Any]]:
    """Well-formed bodies, so that only ownership can be the reason for refusing B."""
    return {
        ("PATCH", "/api/v1/plans/{plan_id}"): {
            "base_revision_id": owner.ids["revision_id"],
            "ops": [{"op": "update", "id": "day-a", "fields": {"name": "Taken over"}}],
        },
        ("POST", "/api/v1/plans/{plan_id}/revisions/{revision_id}/undo"): {"mode": "only_this"},
        ("POST", "/api/v1/plans/{plan_id}/revisions/seen"): {
            "revision_ids": [owner.ids["revision_id"]]
        },
        ("PUT", "/api/v1/exercises/{slug}"): {**CUSTOM_EXERCISE, "name": "Taken over"},
        ("POST", "/api/v1/oauth/requests/{request_id}/decision"): {
            "allow": True,
            "scopes": ["history:read"],
        },
        ("PATCH", "/api/v1/agents/connections/{connection_id}"): {"scopes": ["history:read"]},
    }


def url_for(route: ApiRoute, ids: dict[str, str]) -> str:
    path = route.path
    for name in route.path_params:
        assert name in ids, f"{route}: add A's value for {{{name}}} to the owner fixture"
        path = path.replace(f"{{{name}}}", ids[name])
    return path


@pytest.mark.parametrize("route", WITH_PATH_ID, ids=str)
async def test_other_users_ids_are_not_found(
    owner: Owner,
    intruder: httpx2.AsyncClient,
    route: ApiRoute,
    caplog: pytest.LogCaptureFixture,
) -> None:
    body = None
    if route.has_body:
        known = bodies(owner)
        assert (route.method, route.path) in known, f"{route}: add a well-formed body to bodies()"
        body = known[(route.method, route.path)]
    before = await owner.snapshot()
    caplog.clear()

    response = await intruder.request(route.method, url_for(route, owner.ids), json=body)

    assert response.status_code == 404, response.text
    code = response.json()["error"]["code"]
    # A month is a date, not something a person owns: asking for an empty one is no refusal.
    expected = [] if code == "month_not_found" else [f"Refused: {code} at {route.path}"]
    assert refusals(caplog) == expected
    assert await owner.snapshot() == before


@pytest.mark.parametrize("route", LISTINGS, ids=str)
async def test_listings_show_only_the_callers_data(
    owner: Owner, intruder: httpx2.AsyncClient, route: ApiRoute
) -> None:
    response = await intruder.get(route.path)

    assert response.status_code == 200, response.text
    leaked = [marker for marker in owner.markers() if marker in response.text]
    assert leaked == []


async def test_the_owner_sees_the_markers_in_their_own_listings(owner: Owner) -> None:
    """Guards the listing check: the markers must show up where A looks, or their absence
    from B's answers would prove nothing."""
    for path, marker in [
        ("/api/v1/plans", owner.ids["plan_id"]),
        ("/api/v1/sessions", owner.ids["session_id"]),
        ("/api/v1/today", owner.ids["session_id"]),
        ("/api/v1/progress/strength", owner.ids["slug"]),
        ("/api/v1/workouts/exercises", owner.ids["slug"]),
        ("/api/v1/auth/me", "owner@example.org"),
        ("/api/v1/agents/connections", owner.ids["connection_id"]),
        ("/api/v1/agents/activity", owner.ids["connection_id"]),
        ("/api/v1/me/about", OWNER_GOAL),
    ]:
        assert marker in (await owner.http.get(path)).text, path


async def test_an_export_holds_only_the_callers_data(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """A `POST`, so the walk over the listings does not see it."""
    own, theirs = [await http.post("/api/v1/me/export") for http in (owner.http, intruder)]

    assert (own.status_code, theirs.status_code) == (200, 200)
    for marker in (owner.ids["plan_id"], owner.ids["session_id"], CUSTOM_NAME, OWNER_GOAL):
        assert marker in own.text
    assert [marker for marker in owner.markers() if marker in theirs.text] == []


async def test_nobody_signs_another_user_out(owner: Owner, intruder: httpx2.AsyncClient) -> None:
    before = await owner.snapshot()

    answer = await intruder.post("/api/v1/auth/logout-others")

    assert (answer.status_code, answer.json()) == (200, {"ended": 0})
    assert await owner.snapshot() == before  # still signed in, and nothing is changed


def test_every_authenticated_write_is_covered() -> None:
    """A write route without a path id must be reviewed and placed in one of the two lists."""
    writes = {
        (route.method, route.path)
        for route in AUTHENTICATED
        if route.method != "GET" and not route.path_params
    }

    assert writes == CALLER_SCOPED_WRITES | WRITES_WITH_IDS_IN_BODY


async def test_prepare_with_another_users_plan_is_not_found(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    response = await intruder.post(
        "/api/v1/workouts/prepare", json={"plan_id": owner.ids["plan_id"], "workout_id": "day-a"}
    )

    assert response.status_code == 404


async def test_a_revision_id_of_another_user_gives_nothing_and_changes_nothing(
    owner: Owner, intruder: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """The id a change gets is chosen by the app and comes in the body. On B's own plan, A's id is
    refused; it must not be answered as B's own change sent again."""
    plan = await create_plan(intruder, plan_document(name="Intruder plan"))
    before = await owner.snapshot()

    response = await intruder.patch(
        f"/api/v1/plans/{plan['id']}",
        json={
            "base_revision_id": plan["revision_id"],
            "ops": [{"op": "update", "id": "day-a", "fields": {"name": "Renamed"}}],
            "revision_id": owner.ids["revision_id"],
        },
    )

    assert response.status_code == 409
    assert response.json() == {"error": {"code": "revision_id_taken", "detail": None}}
    assert refusals(caplog) == ["Refused: revision_id_taken at /api/v1/plans/{plan_id}"]
    assert await owner.snapshot() == before
    assert (await intruder.get(f"/api/v1/plans/{plan['id']}")).json() == plan


async def test_another_users_month_is_not_found(owner: Owner, intruder: httpx2.AsyncClient) -> None:
    url = f"/api/v1/progress/months/{owner.ids['month']}"
    assert (await owner.http.get(url)).status_code == 200

    response = await intruder.get(url)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "month_not_found"
    assert [marker for marker in owner.markers() if marker in response.text] == []


async def test_board_with_another_users_plan_is_not_found(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """The ids are in the query, which the route inventory does not walk."""
    response = await intruder.get(
        "/api/v1/progress/board", params={"plan_id": owner.ids["plan_id"], "workout_id": "day-a"}
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "plan_not_found"


async def test_activity_of_another_users_agent_is_not_found(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    response = await intruder.get(
        "/api/v1/agents/activity", params={"connection_id": owner.ids["connection_id"]}
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "connection_not_found"


async def test_another_users_answers_cannot_be_named(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """The version of A's answer is in the body. For B it is one that never was."""
    before = await owner.snapshot()
    [theirs] = (await owner.http.get("/api/v1/me/about")).json()["answers"]
    version = theirs["version"]
    about = "/api/v1/me/about"

    for method, path, body in [
        ("PUT", about, {"topic": "goal", "text": "Taken over", "version": version}),
        ("POST", f"{about}/put-back", {"topic": "goal", "version": version}),
    ]:
        response = await intruder.request(method, path, json=body)
        assert response.status_code == 409
        assert response.json()["error"] == {"code": "about_changed", "detail": {"current": None}}
    # These answer 204 whatever is there, so they tell B nothing either.
    seen = await intruder.post(f"{about}/seen", json={"versions": [version]})
    cleared = await intruder.request("DELETE", about, json={"topic": "goal", "version": version})
    withdrawn = await intruder.delete("/api/v1/me/about/consent")

    assert [r.status_code for r in (seen, cleared, withdrawn)] == [204, 204, 204]
    assert await owner.snapshot() == before
    assert (await intruder.get(about)).json()["answers"] == []


async def test_nobody_learns_another_users_consent(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """The listing walk compares text, and the answer here is only yes or no."""
    consent = "/api/v1/me/about/consent"
    assert (await owner.http.post(consent)).status_code == 204

    assert (await owner.http.get(consent)).json() == {"limits": True}
    assert (await intruder.get(consent)).json() == {"limits": False}


async def test_wall_with_another_users_exercise_is_not_found(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    response = await intruder.get("/api/v1/progress/wall", params={"slug": owner.ids["slug"]})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "exercise_not_found"


async def test_plates_with_another_users_exercise_is_not_found(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    response = await intruder.get("/api/v1/progress/plates", params={"slug": owner.ids["slug"]})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "exercise_not_found"


@pytest.mark.parametrize(
    "change",
    [{}, {"reopens": False}, {"status": "active", "ended_at": None, "reopens": True}],
    ids=["finished", "finished-says-so", "reopened"],
)
async def test_sync_cannot_touch_another_users_session_or_plan(
    owner: Owner,
    intruder: httpx2.AsyncClient,
    change: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    before = await owner.snapshot()
    # B reuses A's session id (with a newer edit time), names A's plan, and logs a set into
    # A's session.
    hijack = session_payload(
        owner.plan,
        started_at=MONDAY,
        session_id=owner.ids["session_id"],
        updated_at=MONDAY + timedelta(days=1),
    ) | {"plan_id": None, "plan_revision_id": None, **change}
    foreign_plan = session_payload(owner.plan, started_at=MONDAY + timedelta(days=2))
    stray_set = set_payload(owner.ids["session_id"], started_at=MONDAY + timedelta(minutes=10))

    result = await sync(intruder, [hijack, foreign_plan], [stray_set])

    assert result["accepted_ids"] == []
    assert result["sessions"] == []  # nor is A's finished workout described, by status or times
    codes = {item["id"]: item["code"] for item in result["rejected"]}
    assert codes == {
        hijack["id"]: "id_conflict",
        foreign_plan["id"]: "unknown_plan",
        stray_set["id"]: "unknown_session",
    }
    # Sync answers 200 and refuses item by item: one line per code, however many items.
    assert refusals(caplog) == [
        "Refused: id_conflict at /api/v1/sync",
        "Refused: unknown_plan at /api/v1/sync",
        "Refused: unknown_session at /api/v1/sync",
    ]
    assert await owner.snapshot() == before


async def test_prepare_and_summary_hold_nothing_of_the_owners(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """B has history of their own. Their marks, totals, stacks and plates come from B's sets
    only: A's squats (60 kg, two sets) and custom lift never reach B's answers."""
    plan = await create_plan(intruder, plan_document(name="Intruder plan"))
    await log_session(intruder, plan, MONDAY, [("40", 5)])
    session_id = await log_session(intruder, plan, MONDAY + timedelta(days=2), [("45", 5)])

    prepared = await prepare(intruder, plan["id"], "day-a")
    summary = (await intruder.get(f"/api/v1/sessions/{session_id}/summary")).json()

    squat = next(i for i in prepared["items"] if i["item_id"] == "a-squat")
    assert Decimal(squat["marks"]["start_kg"]) == 40
    assert Decimal(squat["marks"]["left_kg"]) == 45
    assert squat["marks"]["sessions"] == 2
    assert prepared["totals"]["workouts"] == 2
    assert prepared["totals"]["sets"] == 2
    assert Decimal(prepared["totals"]["volume_kg"]) == 40 * 5 + 45 * 5
    assert [s["session_id"] for s in prepared["stacks"]] != []
    assert Decimal(summary["totals"]["volume_kg"]) == 40 * 5 + 45 * 5
    assert summary["totals"]["workouts"] == 2
    for answer in (prepared, summary):
        text = json.dumps(answer)
        assert [marker for marker in owner.markers() if marker in text] == []
    # A's session is not among B's stacks, and A's summary stays A's.
    assert owner.ids["session_id"] not in {s["session_id"] for s in summary["stacks"]}
    assert (await owner.http.get(f"/api/v1/sessions/{owner.ids['session_id']}/summary")).json()[
        "totals"
    ]["workouts"] == 2


async def test_the_exercise_list_holds_nothing_of_the_owners(
    owner: Owner, intruder: httpx2.AsyncClient
) -> None:
    """The squat is in both lists: B's has B's own last time and bests, never A's."""
    plan = await create_plan(intruder, plan_document(name="Intruder plan"))
    await log_session(intruder, plan, MONDAY, [("40", 5)])

    response = await intruder.get("/api/v1/workouts/exercises")

    assert response.status_code == 200, response.text
    assert [marker for marker in owner.markers() if marker in response.text] == []
    done = {e["slug"]: e["done"] for e in response.json()["exercises"] if e["done"]}
    assert list(done) == [SQUAT]
    assert Decimal(done[SQUAT]["marks"]["start_kg"]) == 40
    assert done[SQUAT]["marks"]["sessions"] == 1
    assert [Decimal(s["kg"]) for s in done[SQUAT]["last"]["sets"]] == [Decimal(40)]
