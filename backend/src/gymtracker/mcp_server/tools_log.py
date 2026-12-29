"""The tool that logs a workout the person told their agent about.

It makes one new finished workout, through the same `sync` the phone uses, and can do nothing else:
the ids are made here, so no workout that is there can be changed, and none is ever reopened. What
is particular about such a workout:

- Nobody timed it. Its sets get a made-up moment on the right day, only to keep their order, and
  `times_known` is false, so that nothing learns from them. Who logged it is in `logged_by`.
- It may be in already: the call was sent twice, or the person logged it in the app as well. What
  counts as the same workout is said at `log_workout`, for agents, and done in `_same_workouts`.
- It is written in the form get_workout_history gives, and always in kilograms.

Everything happens inside `tool_call`, the answer too: the whole workout is kept, or nothing.
"""

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import date as Day
from datetime import datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal, Self
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from mcp.server import MCPServer
from mcp_types import ToolAnnotations
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, WithJsonSchema, model_validator
from sqlalchemy import func, select

from gymtracker.mcp_server.calls import ToolContext, tool_call
from gymtracker.mcp_server.results import UserText, marked, tool_error, user_text
from gymtracker.mcp_server.sent import ReasonNotKept, Text, Words, inlined, must_exist
from gymtracker.mcp_server.tools_plan import may_change
from gymtracker.mcp_server.tools_read import find_plan, settings_of
from gymtracker.oauth.scopes import Scope
from gymtracker.plans import service as plans
from gymtracker.plans.document import ExerciseItem, Section, Workout
from gymtracker.plans.models import Plan
from gymtracker.workouts.models import PerformedSet, WorkoutSession
from gymtracker.workouts.prepare import local_today
from gymtracker.workouts.sync import (
    MAX_SETS,
    SLUG_LENGTH,
    Meters,
    Pain,
    Reps,
    Seconds,
    SessionUpsert,
    SetUpsert,
    SyncIn,
    sync,
)
from gymtracker.workouts.today import local_midnight

MOST_WORKOUTS_A_DAY = 50  # that agents can log for one person: a few weeks caught up at once
MOST_DAYS_BACK = 365
MOST_NAMED = 10  # workouts in one answer
_GRAM = Decimal("0.001")


# --- What agents send -----------------------------------------------------------------------


class SetToLog(BaseModel):
    """One set, as get_workout_history gives it."""

    model_config = ConfigDict(extra="forbid")

    kg: float | None = Field(
        default=None,
        ge=0,
        le=9999.999,
        description="Always kilograms, also for a person who uses pounds: 1 lb is 0.45359237 kg. "
        "Keep three decimals, so that 135 lb is 61.235. Leave it out for body weight.",
    )
    reps: Reps | None = Field(default=None, description="For one side, when `side` is given.")
    seconds: Seconds | None = None
    meters: Meters | None = None
    side: Literal["left", "right"] | None = Field(
        default=None,
        description="Only for a one-sided exercise: the two sides of a set are two entries.",
    )
    warmup: bool = False
    pain: Pain | None = Field(
        default=None,
        description="0 to 10, only when the person said it. Kept only if they allow pain scores.",
    )
    note: Annotated[Text, AfterValidator(lambda note: note or None)] | None = Field(
        default=None,
        max_length=500,
        description="The person's own words about this set. Leave out pain, an injury, an illness "
        "or a pregnancy: a note has no consent for health data. A pain score goes into `pain`.",
    )

    @model_validator(mode="after")
    def _says_what_was_done(self) -> Self:
        if self.reps is None and self.seconds is None and self.meters is None:
            raise ValueError("a set needs reps, seconds or meters")
        return self

    @property
    def weight(self) -> Decimal | None:
        if self.kg is None:
            return None
        return Decimal(str(self.kg)).quantize(_GRAM, ROUND_HALF_UP)


class ExerciseToLog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: Text = Field(max_length=SLUG_LENGTH, description="From search_exercises.")
    sets: list[SetToLog] = Field(min_length=1, max_length=200, description="In the order done.")


Items = Annotated[
    list[ExerciseToLog],
    WithJsonSchema(
        inlined(
            {
                "type": "array",
                "items": ExerciseToLog.model_json_schema(),
                "$defs": ExerciseToLog.model_json_schema().get("$defs", {}),
            }
        )
    ),
    Field(
        min_length=1,
        max_length=50,
        description="Each exercise with every set that was done, in the order done. Never fill in "
        "a set, a weight or a number the person did not tell you: ask.",
    ),
]


# --- Which day, and what is there on it ------------------------------------------------------


@dataclass(frozen=True)
class _DayOfTheirs:
    """One calendar day where the person is, as instants."""

    start: datetime
    end: datetime  # the start of the next one
    noon: datetime


def _day(call: ToolContext, day: Day, timezone: str) -> _DayOfTheirs:
    today = local_today(call.at, timezone)
    if day > today:
        raise tool_error(
            "future_date",
            f"Where the person is, today is {today}. A workout can only be logged once it is done. "
            "Nothing was done.",
        )
    if day < today - timedelta(days=MOST_DAYS_BACK):
        raise tool_error(
            "too_long_ago", "A workout can be logged up to a year back. Nothing was done."
        )
    zone = ZoneInfo(timezone)
    return _DayOfTheirs(
        start=local_midnight(day, zone),
        end=local_midnight(day + timedelta(days=1), zone),
        noon=datetime.combine(day, time(12), tzinfo=zone),
    )


# Exercise, warm-up or not, side, weight, reps, seconds, meters. Pain and notes do not count.
type _SetDone = tuple[str, str, str | None, Decimal | None, int | None, int | None, int | None]


@dataclass(frozen=True)
class _Told:
    """What makes this workout the same as another one."""

    name: str
    plan_id: UUID | None
    workout_id: str
    sets: list[_SetDone]


def _like(name: str) -> str:
    """The name without what nobody hears: case and spaces."""
    return "".join(name.casefold().split())


def _told_sets(items: list[ExerciseToLog]) -> list[_SetDone]:
    return [
        (item.slug, _kind(done), done.side, done.weight, done.reps, done.seconds, done.meters)
        for item in items
        for done in item.sets
    ]


async def _workouts_of(call: ToolContext, day: _DayOfTheirs) -> Sequence[WorkoutSession]:
    """Finished or still open. One that was thrown away does not count."""
    found = await call.db.scalars(
        select(WorkoutSession)
        .where(
            WorkoutSession.started_at >= day.start,
            WorkoutSession.started_at < day.end,
            WorkoutSession.status.in_(["finished", "active"]),
        )
        .order_by(WorkoutSession.started_at, WorkoutSession.id)
    )
    return found.all()


async def _same_workouts(
    call: ToolContext, there: Sequence[WorkoutSession], told: _Told
) -> list[WorkoutSession]:
    """Those of the day that are this workout: by the rule said at `log_workout`."""
    shares = set(
        await call.db.scalars(
            select(PerformedSet.session_id)
            .where(
                PerformedSet.session_id.in_([session.id for session in there]),
                PerformedSet.exercise_slug.in_({done[0] for done in told.sets}),
                PerformedSet.deleted.is_(False),
            )
            .distinct()
        )
    )

    def same(session: WorkoutSession) -> bool:
        same_of_plan = told.plan_id is not None and (
            (session.plan_id, session.workout_id) == (told.plan_id, told.workout_id)
        )
        same_name = _like(session.workout_name) == _like(told.name)
        return same_name or same_of_plan or session.id in shares

    return [session for session in there if same(session)]


async def _exact_repeats(
    call: ToolContext, there: Sequence[WorkoutSession], told: _Told
) -> list[WorkoutSession]:
    """With `second_that_day`: only those with this name and these very sets."""
    named = [session for session in there if _like(session.workout_name) == _like(told.name)]
    sets: dict[UUID, list[_SetDone]] = {session.id: [] for session in named}
    # Columns, not whole rows: agents can fill a day with thousands of sets.
    rows = await call.db.execute(
        select(
            PerformedSet.session_id,
            PerformedSet.exercise_slug,
            PerformedSet.kind,
            PerformedSet.side,
            PerformedSet.weight_kg,
            PerformedSet.reps,
            PerformedSet.duration_s,
            PerformedSet.distance_m,
        )
        .where(PerformedSet.session_id.in_(sets), PerformedSet.deleted.is_(False))
        .order_by(PerformedSet.started_at, PerformedSet.set_index)
    )
    for session_id, slug, kind, side, weight, reps, seconds, meters in rows:
        sets[session_id].append((slug, kind, side, weight, reps, seconds, meters))
    return [session for session in named if sets[session.id] == told.sets]


async def _check_how_many(call: ToolContext) -> None:
    logged = await call.db.scalar(
        select(func.count())
        .select_from(WorkoutSession)
        .where(
            WorkoutSession.logged_by.is_not(None),
            WorkoutSession.server_updated_at > call.at - timedelta(days=1),
        )
    )
    if (logged or 0) >= MOST_WORKOUTS_A_DAY:
        raise tool_error(
            "too_many_workouts",
            f"Agents have logged {MOST_WORKOUTS_A_DAY} workouts in 24 hours, which is the most "
            "there can be. Nothing was done. Go on tomorrow.",
        )


# --- The workout, as the phone would send it ---------------------------------------------------


def _start(
    call: ToolContext, day: _DayOfTheirs, there: Sequence[WorkoutSession], length: timedelta
) -> datetime:
    """A moment on that day: noon, or after the last workout that is there, since it is told later.
    Not in the future, or a workout done after this call would come before it. Only its day and its
    place among the others mean anything.

    One of today that is over by now started its length ago, which can be before a workout of the
    app. Not before another one that was told: the moment of that one is made up, so it proves
    nothing. The length may then end a little after now."""
    after = [w.started_at + timedelta(minutes=1) for w in there if w.status == "finished"]
    second = timedelta(seconds=1)  # room for the sets
    if any(not w.times_known for w in there):
        length = timedelta()
    latest = min(day.end - second, call.at - max(length, second))
    return max(day.start, min(max([day.noon, *after]), latest))


def _kind(done: SetToLog) -> Literal["warmup", "working"]:
    return "warmup" if done.warmup else "working"


def _places(sets: list[SetToLog]) -> Iterator[int]:
    """The number of each set, as the app counts: warm-ups for themselves, and the two sides of a
    set once. The first left belongs to the first right, in whatever order they come."""
    count = {"warmup": 0, "working": 0}
    pairs: dict[str, list[int]] = {"warmup": [], "working": []}
    sides: dict[tuple[str, str], int] = {}
    for done in sets:
        kind = _kind(done)
        if done.side is not None:
            nth = sides.get((kind, done.side), 0)
            sides[kind, done.side] = nth + 1
            if nth < len(pairs[kind]):
                yield pairs[kind][nth]
                continue
            pairs[kind].append(count[kind])
        yield count[kind]
        count[kind] += 1


def _as_sent(
    call: ToolContext,
    told: _Told,
    items: list[ExerciseToLog],
    revision_id: UUID | None,
    started_at: datetime,
    length: timedelta | None,
) -> SyncIn:
    """One new workout. Its plan holds the exercises and no planned sets, since none are known."""
    session_id = uuid4()
    section_id = str(uuid4())
    planned = [ExerciseItem(id=str(uuid4()), exercise=item.slug, sets=[]) for item in items]
    sets: list[SetUpsert] = []
    for item, place in zip(items, planned, strict=True):
        for done, number in zip(item.sets, _places(item.sets), strict=True):
            at = started_at + timedelta(milliseconds=len(sets))
            sets.append(
                SetUpsert(
                    id=uuid4(),
                    session_id=session_id,
                    section_id=section_id,
                    item_id=place.id,
                    exercise_slug=item.slug,
                    set_index=number,
                    kind=_kind(done),
                    side=done.side,
                    weight_kg=done.weight,
                    reps=done.reps,
                    duration_s=done.seconds,
                    distance_m=done.meters,
                    pain=done.pain,
                    note=done.note,
                    started_at=at,
                    completed_at=at,
                    client_updated_at=call.at,
                )
            )
    session = SessionUpsert(
        id=session_id,
        plan_id=told.plan_id,
        plan_revision_id=revision_id,
        workout_id=told.workout_id,
        workout_name=told.name,
        snapshot=Workout(
            id=told.workout_id,
            name=told.name,
            sections=[Section(id=section_id, items=list(planned))],
        ),
        status="finished",
        started_at=started_at,
        ended_at=started_at + length if length else None,
        client_updated_at=call.at,
    )
    return SyncIn(sessions=[session], sets=sets)


# --- The tool -------------------------------------------------------------------------------


class AlreadyLogged(BaseModel):
    session_id: UUID
    workout_name: UserText
    logged_by: UserText | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="The agent that logged it. Not there for a workout done with the app.",
    )
    still_open: bool = Field(
        default=False,
        exclude_if=lambda value: not value,
        description="The person is doing it in the app, or has not finished it there.",
    )


def _maybe(description: str) -> Any:
    """A field that is only there when it says something."""
    return Field(default=None, exclude_if=lambda value: not value, description=description)


class WorkoutLogged(BaseModel):
    logged: bool = Field(description="False: nothing was done. Then see `already_logged`.")
    session_id: UUID | None = _maybe("The new workout.")
    date: Day
    weekday: str
    workout_name: UserText
    sets: int | None = _maybe("How many sets were logged. Two sides count as one.")
    pain_left_out: bool | None = _maybe(
        "The person does not allow pain scores, so those you sent were not kept. Tell them."
    )
    already_logged: list[AlreadyLogged] | None = _maybe(
        "The workouts of that day that this one looks the same as."
    )
    next: str | None = _maybe("What to do now.")


_NEXT = (
    "Nothing was done. If you got no answer to an earlier call, this is that workout. If the "
    "person did another workout besides, ask them, and call again with second_that_day true."
)
_NEXT_EXACT = (
    "Nothing was done: this very workout is there already. If the person really did the same twice "
    "that day, call again with another workout_name."
)


async def _workout_of_plan(
    call: ToolContext, plan_id: str | None, workout_id: str | None
) -> tuple[Plan, Workout] | None:
    if plan_id is None and workout_id is None:
        return None
    if plan_id is None or workout_id is None:
        raise tool_error(
            "plan_and_workout",
            "Give plan_id and workout_id together, or neither. Nothing was done.",
        )
    plan = await find_plan(call.db, plan_id)
    doc = plans.document_of(await plans.current_revision(call.db, plan))
    for workout in doc.workouts:
        if workout.id == workout_id:
            return plan, workout
    raise tool_error(
        "workout_not_found",
        "The plan has no workout with this id. get_plan gives the `id` of each. Nothing was done.",
    )


async def log_workout(
    date: Annotated[
        Day,
        Field(
            description="The day it was done, where the person is, as 2026-01-31. get_profile says "
            "which day is today. Up to a year back."
        ),
    ],
    items: Items,
    reason: ReasonNotKept,
    workout_name: Annotated[
        Words | None,
        Field(
            min_length=1,
            max_length=80,
            description="What the person calls it. Can be left out with a `workout_id`: then it is "
            "the name in the plan.",
        ),
    ] = None,
    duration_min: Annotated[
        int | None,
        Field(ge=1, le=1440, description="How long it took, in minutes, only if they said so."),
    ] = None,
    plan_id: Annotated[
        Text | None,
        Field(
            max_length=64,
            description="Only when it was a workout of one of their plans: that plan. Then "
            "`workout_id` is needed too.",
        ),
    ] = None,
    workout_id: Annotated[
        Text | None,
        Field(max_length=64, description="Which workout of the plan it was, from get_plan."),
    ] = None,
    second_that_day: Annotated[
        bool,
        Field(
            description="True only when the person has confirmed that this is another workout than "
            "those of that day."
        ),
    ] = False,
) -> WorkoutLogged:
    """Log a workout the person did and tells you about, as one new finished workout. First say it
    back to them: the day, each exercise, the weights with their unit, and the reps. Log it only
    after a clear yes, because no tool can change or remove it. They can correct it in the app.

    A workout is not logged twice. The day already has it when a workout there, finished or still
    open, logged by an agent or in the app, has the same name, is the same workout of the same
    plan, or shares an exercise. Then nothing is done, `logged` is false, and the answer names it.
    With `second_that_day` only the very same workout is held back: the same name and the same
    sets. So a call that is sent again does not log a second time, unless the person has changed or
    deleted the workout in the app since.

    It counts like any workout done with the app, except that nothing is learnt about how long
    things take. Weights are kilograms, also when the person says pounds.
    """
    async with tool_call("log_workout", Scope.WORKOUTS_WRITE) as call:
        await may_change(call, a_plan=False)
        day = _day(call, date, (await settings_of(call.db)).timezone)
        if sum(len(item.sets) for item in items) > MAX_SETS:
            raise tool_error(
                "too_many_sets", f"One workout can have {MAX_SETS} sets. Nothing was done."
            )
        await must_exist(call.db, {item.slug for item in items})
        of_plan = await _workout_of_plan(call, plan_id, workout_id)
        plan, workout = of_plan or (None, None)
        name = (workout_name or (workout.name if workout else "")).strip()
        if not name:  # a plan can have a workout whose name is a space
            raise tool_error("name_needed", "Give a workout_name. Nothing was done.")
        told = _Told(
            name=name,
            plan_id=plan.id if plan else None,
            workout_id=workout.id if workout else str(uuid4()),
            sets=_told_sets(items),
        )

        there = await _workouts_of(call, day)
        same = await (_exact_repeats if second_that_day else _same_workouts)(call, there, told)
        if same:
            return WorkoutLogged(
                logged=False,
                date=date,
                weekday=f"{date:%A}",
                workout_name=marked(told.name),
                already_logged=[
                    AlreadyLogged(
                        session_id=session.id,
                        workout_name=marked(session.workout_name),
                        logged_by=user_text(session.logged_by),
                        still_open=session.status == "active",
                    )
                    for session in same[:MOST_NAMED]
                ],
                next=_NEXT_EXACT if second_that_day else _NEXT,
            )
        await _check_how_many(call)

        length = timedelta(minutes=duration_min) if duration_min else None
        started_at = _start(call, day, there, length or timedelta())
        body = _as_sent(
            call, told, items, plan.current_revision_id if plan else None, started_at, length
        )
        result = await sync(
            call.db,
            call.grant.user_id,
            body,
            call.at,
            dictated_to=call.grant.client_name or "An agent",
        )
        refusals = {refusal.code for refusal in result.rejected}
        if refusals - {"health_consent_required"}:
            raise RuntimeError("a new workout was refused")  # nothing of it is kept
        call.session_id = body.sessions[0].id
        return WorkoutLogged(
            logged=True,
            session_id=body.sessions[0].id,
            date=date,
            weekday=f"{date:%A}",
            workout_name=marked(told.name),
            sets=len({(done.item_id, done.kind, done.set_index) for done in body.sets}),
            pain_left_out="health_consent_required" in refusals,
        )


def add_log_tools(server: MCPServer[Any]) -> None:
    # It only adds, and sent again it does nothing more. The limits of that: see `log_workout`.
    only_adds = ToolAnnotations(
        read_only_hint=False, destructive_hint=False, idempotent_hint=True, open_world_hint=False
    )
    server.tool(annotations=only_adds)(log_workout)
