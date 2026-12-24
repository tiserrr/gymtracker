"""Today's figures (spec §3): the plate, nearly yours, the last workouts and the plates won.

The rules are the workout's own: marks and plates from `bests.py` and `plates.py`, held lifts
from `held.py`, as in Progress. Nothing is stored. The working sets are read once, and the number of
queries does not grow with the number of lifts.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from itertools import groupby
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise
from gymtracker.plans import service as plans
from gymtracker.progress.bests import LoggedFact, marks
from gymtracker.progress.facts import Stack, load_facts, logged_by_lift, recent_stacks, totals_of
from gymtracker.progress.goals import LiftGoal, choose_goals
from gymtracker.progress.held import Held, held_lifts
from gymtracker.progress.plates import (
    Family,
    Units,
    milestone_days,
    weight_goal,
    won_days,
)
from gymtracker.progress.queries import exercise_names
from gymtracker.users.models import UserSettings
from gymtracker.workouts.planned import planned_items
from gymtracker.workouts.prepare import prepare_workout

STACKS = 6  # "last two weeks"
PLATES = 24  # the newest plates won; the rest are in Progress
_SAME_DAY: dict[Family, int] = {"weight": 0, "workouts": 1, "lifted": 2}


class WonPlate(BaseModel):
    family: Family
    value: Decimal  # the user's unit, or a number of workouts, or tonnes (tons)
    slug: str | None  # None for workouts and lifted
    name: str | None
    won_on: date


class Board(BaseModel):
    goal: LiftGoal
    nearly: list[LiftGoal]
    stacks: list[Stack]  # the last 6 workouts, oldest first
    plates: list[WonPlate]  # newest first, at most 24
    plates_total: int


async def _todays_lifts(
    db: AsyncSession,
    plan_id: UUID,
    workout_id: str,
    now: datetime,
    zone: ZoneInfo,
    facts: list[LoggedFact],
) -> tuple[list[str], dict[str, Held]]:
    """The slugs of the workout in its order, and the lifts held today by this plan: all of
    them, not only the workout's, so that none of them is nearly yours."""
    prepared = await prepare_workout(db, plan_id, workout_id, now, facts)
    order = [item.slug for item in planned_items(prepared.session_template.workout)]
    plan = await plans.get_plan(db, plan_id)
    doc = plans.document_of(await plans.current_revision(db, plan))
    return order, held_lifts(doc, facts, now.astimezone(zone).date())


def finished_sessions(facts: Sequence[LoggedFact]) -> list[tuple[date, Decimal]]:
    """(day, kg lifted) of every finished session with a working set, oldest first.

    Built from the working sets, so a session counts here exactly as `totals_of` counts it for
    the workout and Finish (Ruling T1a): one with only warm-ups is not a workout done.
    """
    return [
        (sets[0].day, totals_of(sets).volume_kg)
        for sets in (list(group) for _, group in groupby(facts, key=lambda f: f.session_id))
    ]


def plates_won(
    lifts: Mapping[str, list[LoggedFact]],
    equipment: Mapping[str, str],
    names: Mapping[str, str],
    sessions: Sequence[tuple[date, Decimal]],
    units: Units,
) -> list[WonPlate]:
    """Every plate won, newest first; on one day the weights (heaviest first), then workouts,
    then lifted."""
    plates = [
        WonPlate(family="weight", value=value, slug=slug, name=names.get(slug), won_on=day)
        for slug, sets in lifts.items()
        for value, day in won_days(sets, equipment.get(slug, ""), units)
    ]
    plates += [
        WonPlate(family=family, value=value, slug=None, name=None, won_on=day)
        for family in ("workouts", "lifted")
        for value, day in milestone_days(sessions, family, units)
    ]
    plates.sort(key=lambda p: (-p.won_on.toordinal(), _SAME_DAY[p.family], -p.value))
    return plates


async def board(db: AsyncSession, now: datetime, chosen: tuple[UUID, str] | None) -> Board:
    """Today's figures; `chosen` is the plan and workout Today shows, if there is one."""
    settings = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    units: Units = "lb" if settings.units == "lb" else "kg"
    zone = ZoneInfo(settings.timezone)
    facts = await load_facts(db, zone)
    # First, so that a plan that is not the caller's is a 404 before anything else is read.
    today, held = await _todays_lifts(db, *chosen, now, zone, facts) if chosen else ([], {})

    lifts = logged_by_lift(facts)
    exercises = list(await db.scalars(select(Exercise).where(Exercise.slug.in_(lifts))))
    by_id = await exercise_names(db, [e.id for e in exercises]) if exercises else {}
    names = {e.slug: by_id[e.id] for e in exercises}
    # A deleted custom exercise has no row: no name, and "" gets the plates of "other", as on
    # the phone.
    equipment = {e.slug: e.equipment for e in exercises}

    goals = []
    for slug, sets in lifts.items():
        lift = marks([logged.fact for logged in sets])
        if goal := weight_goal(lift, equipment.get(slug, ""), units):
            goals.append(LiftGoal.of(goal, slug, names.get(slug)))
    sessions = finished_sessions(facts)
    goal_today, nearly = choose_goals(goals, today, held, totals_of(facts).workouts)
    plates = plates_won(lifts, equipment, names, sessions, units)
    return Board(
        goal=goal_today,
        nearly=nearly,
        stacks=await recent_stacks(db, zone, STACKS, facts),
        plates=plates[:PLATES],
        plates_total=len(plates),
    )
