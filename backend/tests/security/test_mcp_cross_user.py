"""One person's agent tries to read or change another person's data through the tools (spec §11).

The owner has everything a tool can name: a plan they follow, a draft, changes, a finished workout,
one that is open, an exercise of their own, pain scores, and answers in About you, Pain and
limits too. The agent of somebody else, with every
permission, then calls every tool with the owner's ids of every kind, also next to ids of its own
person. Nothing of the owner's may come back, no error may tell that an id exists, and all of the
owner's rows must stay as they were.

The cases go by the closed list of tools (`mcp/test_inventory.py`). A new tool fails here until it
has cases of its own.
"""

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from test_inventory import TOOLS

from conftest import ConnectAgent as Connect
from conftest import SignedInClient
from workouts_support import (
    MONDAY,
    ROW,
    SQUAT,
    activate,
    create_plan,
    plan_document,
    session_payload,
    set_payload,
    sync,
)

pytestmark = pytest.mark.usefixtures("seeded_library")

SECRET = "Zanzibar"  # in everything the owner wrote
WHY = "Test"
NEW_SET = {"op": "update", "id": "a-squat", "fields": {"notes": "Slow"}}


@pytest.fixture
def app(agents_app: FastAPI) -> FastAPI:
    return agents_app


@dataclass
class Person:
    """The ids of everything one person has."""

    plan: str
    revision: str
    draft: str
    draft_revision: str
    first_revision: str
    workout: str
    item: str
    session: str
    open_session: str
    slug: str
    goal: str  # the version of the answer in About you

    @property
    def names(self) -> list[str]:
        return list(vars(self).values())


async def person(http: httpx2.AsyncClient, tag: str) -> Person:
    """With ids of parts of a plan that say whose they are."""
    await http.post("/api/v1/me/consent/health")
    made = await http.post(
        "/api/v1/exercises",
        json={
            "name": f"{tag} pull",
            "equipment": "other",
            "body_region": "upper",
            "measure": "weight_reps",
            "primary_muscles": ["chest"],
        },
    )
    slug = made.json()["slug"]
    document = json.loads(
        json.dumps(plan_document(name=f"{tag} plan"))
        .replace('"day-a"', f'"{tag}-day-a"')
        .replace('"a-squat"', f'"{tag}-squat"')
    )
    plan, draft = (
        await create_plan(http, document),
        await create_plan(http, document | {"name": f"{tag} draft"}),
    )
    await activate(http, plan["id"])
    changed = await http.patch(
        f"/api/v1/plans/{plan['id']}",
        json={
            "base_revision_id": plan["revision_id"],
            "ops": [{"op": "update", "id": f"{tag}-squat", "fields": {"notes": f"{tag} note"}}],
            "reason": f"{tag} reason",
        },
    )
    assert changed.status_code == 200, changed.text
    now = changed.json()
    done = session_payload(now, started_at=MONDAY)
    still_open = session_payload(now, started_at=MONDAY + timedelta(days=2), status="active")
    sets = [
        set_payload(session["id"], item_id=f"{tag}-squat", slug=name, started_at=MONDAY)
        | {"pain": 7, "note": f"{tag} knee"}
        for session in (done, still_open)
        for name in (SQUAT, slug)
    ]
    assert (await sync(http, [done, still_open], sets))["rejected"] == []
    await http.post("/api/v1/me/about/consent")
    versions = {}
    for topic in ("goal", "limits"):
        body = {"topic": topic, "text": f"{tag} wrist", "version": None}
        written = await http.put("/api/v1/me/about", json=body)
        assert written.status_code == 200, written.text
        versions[topic] = written.json()["version"]
    return Person(
        plan=plan["id"],
        revision=now["revision_id"],
        draft=draft["id"],
        draft_revision=draft["revision_id"],
        first_revision=plan["revision_id"],
        workout=f"{tag}-day-a",
        item=f"{tag}-squat",
        session=done["id"],
        open_session=still_open["id"],
        slug=slug,
        goal=versions["goal"],
    )


# Arguments, and the error they have to give. None: an answer, about the agent's own person.
Case = tuple[dict[str, Any], str | None]
Cases = Callable[[Person, Person], list[Case]]


def _on(plan: str, base: str, **more: Any) -> dict[str, Any]:
    return {"plan_id": plan, "base_revision_id": base, "reason": WHY, **more}


def _change(theirs: Person, own: Person) -> list[Case]:
    ops = [{"op": "update", "id": theirs.item, "fields": {"notes": "Mine now"}}]
    use_theirs = [{"op": "update", "id": own.item, "fields": {"exercise": theirs.slug}}]
    return [
        (_on(theirs.plan, theirs.revision, ops=ops), "plan_not_found"),
        (_on(theirs.draft, theirs.draft_revision, ops=ops), "plan_not_found"),
        (_on(own.plan, theirs.revision, ops=ops), "stale_plan"),
        (_on(own.plan, own.revision, ops=ops), "unknown_id"),
        (_on(own.plan, own.revision, ops=use_theirs), "unknown_exercise"),
    ]


def _swap(theirs: Person, own: Person) -> list[Case]:
    return [
        (_on(theirs.plan, theirs.revision, item_id=theirs.item, new_slug=ROW), "plan_not_found"),
        (
            _on(theirs.draft, theirs.draft_revision, item_id=theirs.item, new_slug=ROW),
            "plan_not_found",
        ),
        (_on(own.plan, theirs.revision, item_id=own.item, new_slug=ROW), "stale_plan"),
        (_on(own.plan, own.revision, item_id=theirs.item, new_slug=ROW), "item_not_found"),
        (_on(own.plan, own.revision, item_id=own.item, new_slug=theirs.slug), "exercise_not_found"),
    ]


def _undo(theirs: Person, own: Person) -> list[Case]:
    return [
        (_on(theirs.plan, theirs.revision, revision_id=theirs.revision), "plan_not_found"),
        (_on(own.plan, theirs.revision, revision_id=own.revision), "stale_plan"),
        *(
            (_on(own.plan, own.revision, revision_id=revision, **mode), "revision_not_found")
            for revision in (theirs.revision, theirs.first_revision, theirs.draft_revision)
            for mode in ({}, {"mode": "only_this"}, {"mode": "restore_before"})
        ),
    ]


def _follow(theirs: Person, own: Person) -> list[Case]:
    return [
        ({"plan_id": theirs.plan, "instead_of": own.plan}, "plan_not_found"),
        ({"plan_id": theirs.draft, "instead_of": own.plan}, "plan_not_found"),
        ({"plan_id": own.draft, "instead_of": theirs.plan}, "other_plan_followed"),
        ({"plan_id": own.draft, "instead_of": own.plan}, None),
    ]


def _log(theirs: Person, own: Person) -> list[Case]:
    def told(slug: str = SQUAT, **more: Any) -> dict[str, Any]:
        items = [{"slug": slug, "sets": [{"kg": 60, "reps": 8}]}]
        return {"date": "2026-12-04", "items": items, "reason": WHY, "workout_name": "Mine", **more}

    return [
        (told(plan_id=theirs.plan, workout_id=theirs.workout), "plan_not_found"),
        (told(plan_id=theirs.draft, workout_id=theirs.workout), "plan_not_found"),
        (told(plan_id=own.plan, workout_id=theirs.workout), "workout_not_found"),
        (told(plan_id=theirs.plan, workout_id=own.workout), "plan_not_found"),
        (told(slug=theirs.slug), "unknown_exercise"),
        # The days the owner trained: their workouts are not what the agent's person has there.
        # It names those of its own person that share an exercise, and would name the owner's too.
        (told(date="2026-12-07"), None),
        (told(date="2026-12-09"), None),
        (told(date="2026-12-07", second_that_day=True), None),
        (told(plan_id=own.plan, workout_id=own.workout), None),
    ]


def _about(theirs: Person, own: Person) -> list[Case]:
    def told(topic: str, version: str) -> dict[str, Any]:
        return {"answers": [{"topic": topic, "text": "Mine now", "version": version}]}

    return [
        (told("goal", theirs.goal), "about_changed"),
        (told("days", theirs.goal), "about_changed"),
        # The agent's own person has none about this, whatever the owner has.
        (told("days", "none"), None),
        (told("goal", own.goal), None),
    ]


CASES: dict[str, Cases] = {
    "get_coaching_guide": lambda theirs, own: [({}, None)],
    "update_about_you": _about,
    "get_profile": lambda theirs, own: [({}, None)],
    "search_exercises": lambda theirs, own: [
        ({"q": SECRET}, None),
        ({"q": theirs.slug}, None),
        ({"muscle": "chest", "equipment": "other"}, None),
    ],
    "get_exercise": lambda theirs, own: [({"slug": theirs.slug}, "exercise_not_found")],
    "get_plan": lambda theirs, own: [
        ({}, None),
        ({"plan_id": theirs.plan}, "plan_not_found"),
        ({"plan_id": theirs.draft}, "plan_not_found"),
        ({"plan_id": theirs.plan, "workout_id": theirs.workout}, "plan_not_found"),
        ({"plan_id": own.plan, "workout_id": theirs.workout}, "workout_not_found"),
        ({"workout_id": theirs.workout}, "workout_not_found"),
    ],
    "get_workout_history": lambda theirs, own: [
        ({"limit": 20}, None),
        ({"since": "2026-01-01"}, None),
        ({"before": theirs.session}, "workout_not_found"),
        ({"before": theirs.open_session}, "workout_not_found"),
    ],
    "get_exercise_progress": lambda theirs, own: [
        ({"slug": SQUAT}, None),
        ({"slug": theirs.slug}, "exercise_not_found"),
    ],
    "list_plan_changes": lambda theirs, own: [
        ({"plan_id": own.plan}, None),
        ({"plan_id": theirs.plan}, "plan_not_found"),
        ({"plan_id": theirs.draft}, "plan_not_found"),
    ],
    "create_plan": lambda theirs, own: [
        # The same name as the owner's: not taken for a plan that is there already.
        ({"document": plan_document(name="Mine"), "reason": WHY, "make_active": True}, None),
        (
            {
                "document": json.loads(
                    json.dumps(plan_document(name="Mine")).replace(SQUAT, theirs.slug)
                ),
                "reason": WHY,
            },
            "unknown_exercise",
        ),
    ],
    "change_plan": _change,
    "swap_exercise": _swap,
    "undo_plan_change": _undo,
    "follow_plan": _follow,
    "create_exercise": lambda theirs, own: [
        (
            {
                "name": "Odd sled walk",
                "equipment": "other",
                "body_region": "lower",
                "measure": "distance",
                "primary_muscles": ["chest"],
                "not_the_same_as": [theirs.slug, own.slug],
                "reason": WHY,
            },
            None,
        )
    ],
    "log_workout": _log,
}


async def everything_of(owner_engine: AsyncEngine, user_id: UUID) -> dict[str, list[Any]]:
    """Every row of every table that belongs to this person, whatever tables there are."""
    async with owner_engine.connect() as conn:
        tables = await conn.scalars(
            text(
                "SELECT table_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1"
            )
        )
        found = {}
        for table, column in [*((name, "user_id") for name in tables.all()), ("users", "id")]:
            rows = await conn.scalars(
                text(f'SELECT to_jsonb(t) FROM "{table}" t WHERE {column} = :id ORDER BY 1'),
                {"id": user_id},
            )
            found[table] = list(rows)
    return found


def test_every_tool_has_cases() -> None:
    assert set(CASES) == set(TOOLS)


@pytest.mark.parametrize("tool", TOOLS)
async def test_nothing_of_somebody_else(
    signed_in_client: SignedInClient, connect: Connect, owner_engine: AsyncEngine, tool: str
) -> None:
    owner = await signed_in_client("ada@example.org")
    other = await signed_in_client("ben@example.org")
    theirs, own = await person(owner, SECRET), await person(other, "Mine")
    owner_id = UUID((await owner.get("/api/v1/auth/me")).json()["id"])
    before = await everything_of(owner_engine, owner_id)
    # Otherwise the comparison would prove nothing.
    for table in (
        "plans",
        "plan_revisions",
        "workout_sessions",
        "performed_sets",
        "exercises",
        "about_answers",
    ):
        assert before[table], table
    agent = await connect(other)

    for arguments, code in CASES[tool](theirs, own):
        result = await agent.call(tool, **arguments)

        said = json.dumps(result)
        assert result.get("isError", False) is (code is not None), (arguments, said)
        if code:
            assert f": {code}: " in result["content"][0]["text"], said
        sent = json.dumps(arguments)
        for name in [SECRET, str(owner_id), *theirs.names]:
            # An error may name the slug that was sent. Not more than that.
            if not (code == "unknown_exercise" and name == theirs.slug and name in sent):
                assert name not in said, (arguments, name)

    assert await everything_of(owner_engine, owner_id) == before


@pytest.mark.parametrize("tool", TOOLS)
async def test_no_error_tells_that_an_id_exists(
    signed_in_client: SignedInClient, connect: Connect, tool: str
) -> None:
    """Word for word the same as for ids that nobody has."""
    owner = await signed_in_client("ada@example.org")
    other = await signed_in_client("ben@example.org")
    theirs, own = await person(owner, SECRET), await person(other, "Mine")
    nobody = Person(**{name: str(uuid4()) for name in vars(theirs)})
    nobody.slug = theirs.slug[:-1] + "x"
    agent = await connect(other)

    for (arguments, code), (invented, _) in zip(
        CASES[tool](theirs, own), CASES[tool](nobody, own), strict=True
    ):
        if code is None:
            continue
        real, none = [await agent.call(tool, **sent) for sent in (arguments, invented)]
        told = real["content"][0]["text"].replace(theirs.slug, nobody.slug)
        assert told == none["content"][0]["text"]
