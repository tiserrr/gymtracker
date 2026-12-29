"""The tools that read: profile, exercises, the plan and its changes, workouts, progress.

Thin adapters over the services the app itself uses, so an agent gets the figures of the screens.
What is decided here is only what an agent may see, and in which form:

- What a person or an import wrote is marked (`user_text`): names, notes, and every field of a
  private exercise. In a plan everything is marked that is not known to be ours, so a field added
  to plans later is marked too. A slug the library does not know counts as somebody's words.
- Pain is there only with the person's consent, asked at each call. Without it the scores are not
  read at all, so what is worked out from them (a held lift) does not tell either.
- So it is with Pain and limits in About you, which has a consent of its own.
- An answer has a bounded size. One that leaves something out has `cut`, which says how to go on.

The docstrings and descriptions are read by agents. Weights are kilograms.
"""

from collections.abc import Collection, Iterable, Sequence
from datetime import date, datetime
from decimal import Decimal
from functools import partial
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from mcp.server import MCPServer
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field
from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.about.service import About, Topic, read_about
from gymtracker.errors import ApiError
from gymtracker.exercises.models import Exercise
from gymtracker.exercises.routes import exercise_detail, find_exercise, locale_of
from gymtracker.exercises.search import ExerciseSummary
from gymtracker.exercises.search import search_exercises as search
from gymtracker.mcp_server.calls import tool_call
from gymtracker.mcp_server.results import (
    LIST_BYTES,
    MOST_BYTES,
    SHORTER,
    AgentToolError,
    UserText,
    first_that_fit,
    fits,
    halved_to_fit,
    marked,
    shorten,
    shortened,
    size_of,
    tool_error,
    user_text,
)
from gymtracker.oauth.scopes import Scope
from gymtracker.plans import service as plans
from gymtracker.plans.describe import ChangeLine, render_en
from gymtracker.plans.document import PlanDocument
from gymtracker.plans.models import Plan, PlanRevision
from gymtracker.plans.prediction import predict_plan, slugs_in
from gymtracker.plans.service import RevisionSummary
from gymtracker.progress.facts import SetFigures
from gymtracker.progress.held import Held
from gymtracker.progress.log import duration_s, load_log
from gymtracker.progress.periods import last_weeks
from gymtracker.progress.queries import SessionSets, exercise_names, known_exercise
from gymtracker.progress.trend import Result, lift_progress
from gymtracker.users.consent import has_health_consent
from gymtracker.users.models import UserSettings
from gymtracker.workouts.finish import group_by_item
from gymtracker.workouts.models import PerformedSet, WorkoutSession
from gymtracker.workouts.prepare import local_today
from gymtracker.workouts.today import local_midnight

Words = str | UserText  # plain when it is ours, marked when a person wrote it


def _left_out(value: object) -> bool:
    return value is None or value is False


def _nothing(value: object) -> bool:
    return not value


# Not in the answer at all when there is nothing to say, which keeps long answers small.
_MAYBE = Field(default=None, exclude_if=_left_out)

Cut = Annotated[
    str | None,
    Field(
        default=None,
        exclude_if=_left_out,
        description="Only there when something was left out: what, and how to get the rest.",
    ),
]


# --- Shared by the tools --------------------------------------------------------------------


def _number(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def words_to_find(value: str) -> str:
    """What to search for. Control characters are in no name, and the database refuses one."""
    return "".join(char if char.isprintable() else " " for char in value).strip()


def slug_to_find(value: str) -> str:
    """The slug exactly as sent: a near miss must not find another exercise. The database cannot
    even be asked about a zero character, so that finds nothing."""
    return "" if "\x00" in value else value


def id_of(value: str) -> UUID | None:
    try:
        return UUID(value)
    except ValueError:
        return None


def no_such_exercise() -> AgentToolError:
    return tool_error(
        "exercise_not_found",
        "There is no exercise with this slug. Look it up with search_exercises, and use the slug "
        "it gives.",
    )


async def settings_of(db: AsyncSession) -> UserSettings:
    settings: UserSettings | None = await db.scalar(select(UserSettings))
    if settings is None:
        raise RuntimeError("user has no settings row")  # create_user always inserts one
    return settings


async def names_of(db: AsyncSession, slugs: Collection[str]) -> dict[str, Words]:
    """The names of those the person can see in the library. A slug that is not in here is
    somebody's words (`_slug`)."""
    rows = (
        await db.execute(
            select(Exercise.id, Exercise.slug, Exercise.user_id).where(
                Exercise.slug.in_(set(slugs))
            )
        )
    ).all()
    names = await exercise_names(db, [row.id for row in rows])
    return {
        row.slug: names[row.id] if row.user_id is None else marked(names[row.id]) for row in rows
    }


def _slug(slug: str, names: dict[str, Words]) -> Words:
    return slug if slug in names else marked(slug)


async def find_plan(db: AsyncSession, plan_id: str, *, for_update: bool = False) -> Plan:
    """Any plan the person has. One error for an unknown, a deleted and somebody else's plan, and
    for what is no id."""
    wanted = id_of(plan_id)
    if wanted is not None:
        try:
            plan = await plans.get_plan(db, wanted, for_update=for_update)
        except ApiError:
            pass
        else:
            if plan.archived_at is None:
                return plan
    raise tool_error(
        "plan_not_found",
        "The person has no plan with this id. get_profile lists their plans with the `plan_id` of "
        "each.",
    )


# --- Profile --------------------------------------------------------------------------------


class PlanListed(BaseModel):
    plan_id: UUID
    name: UserText
    followed: bool = Field(description="Whether this is the plan the person trains by.")


class AboutAnswer(BaseModel):
    topic: Topic
    text: UserText
    version: UUID = Field(description="What update_about_you takes to replace this answer.")
    written_on: date
    by: Literal["person", "agent"]
    agent: UserText | None = Field(
        default=None, exclude_if=_left_out, description="The name the agent gave itself."
    )


AboutYou = Annotated[
    list[AboutAnswer],
    Field(
        description="What the person told about themselves, on their About you page or through an "
        "agent. `limits` is Pain and limits."
    ),
]


def about_you(about: About, zone: ZoneInfo) -> list[AboutAnswer]:
    """Limits only with their consent, also if there should be an answer without it."""
    return [
        AboutAnswer(
            topic=answer.topic,
            text=marked(answer.text),
            version=answer.version,
            written_on=answer.written_at.astimezone(zone).date(),
            by="agent" if answer.written_by == "agent" else "person",
            agent=user_text(answer.agent),
        )
        for answer in about.answers
        if answer.topic is not Topic.limits or about.limits_consent
    ]


class Profile(BaseModel):
    units: Literal["kg", "lb"] = Field(description="What the person sees. Tools always use kg.")
    time_zone: str
    today: date = Field(description="In the person's time zone, like every date here.")
    weekday: str
    active_plan_id: UUID | None = Field(
        default=None, exclude_if=_left_out, description="The plan the person follows."
    )
    plans: list[PlanListed] = Field(
        description="Every plan they have, the followed one first, then the newest. get_plan "
        "reads each of them."
    )
    planned_workouts_a_week: int | None = Field(
        default=None,
        exclude_if=_left_out,
        description="Not there for a rotation: its workouts have no fixed days.",
    )
    followed_since: date | None = Field(
        default=None,
        exclude_if=_left_out,
        description="Since when they follow this plan. Judge missed days only from then on.",
    )
    is_unchanged_sample_plan: bool = Field(
        description="True: they follow our sample plan, as we made it. It is not their choice. "
        "False also for a sample plan from before this was kept."
    )
    finished_workouts: int = Field(description="How many there are in all.")
    first_workout: date | None = _MAYBE
    last_workout: date | None = _MAYBE
    about_you: AboutYou
    missing_answers: list[Topic] = Field(
        description="What About you does not say yet. `limits` only when it could be saved there."
    )
    may_read_pain: bool = Field(description="Whether the person allows reading pain scores.")
    may_edit_plans: bool = Field(
        description="Whether you may change plans, and save to About you. If not, connecting again "
        "lets the person change that."
    )
    may_log_workouts: bool
    may_save_limits: bool = Field(
        description="Whether you may save Pain and limits. False though you may edit plans: the "
        "person has it off, and only they can turn it on, on the About you page."
    )
    next: str
    cut: Cut


_READ_THE_GUIDE = (
    "Before you talk about their training or a plan, call get_coaching_guide, unless you have it "
    "already. It says how to begin with somebody new, and with somebody who trains here."
)
_SHORT_NAMES = "Long names of plans are shortened and end in an ellipsis."
_FEWER_PLANS = "The oldest plans are left out. The person can see them in the app, under Plan."


async def _listed_plans(db: AsyncSession) -> list[PlanListed]:
    """The names come out of the documents one by one: a whole plan can be big."""
    rows = await db.execute(
        select(Plan.id, Plan.is_active, PlanRevision.snapshot["name"].astext.label("name"))
        .join(PlanRevision, PlanRevision.id == Plan.current_revision_id)
        .where(Plan.archived_at.is_(None))
        .order_by(Plan.is_active.desc(), Plan.created_at.desc(), Plan.id)
    )
    return [
        PlanListed(plan_id=row.id, name=marked(row.name), followed=row.is_active) for row in rows
    ]


class _Trained(BaseModel):
    finished_workouts: int
    first_workout: date | None
    last_workout: date | None


async def _trained(db: AsyncSession, zone: ZoneInfo) -> _Trained:
    started = WorkoutSession.started_at
    count, first, last = (
        await db.execute(
            select(func.count(), func.min(started), func.max(started)).where(
                WorkoutSession.status == "finished"
            )
        )
    ).one()
    return _Trained(
        finished_workouts=count,
        first_workout=first.astimezone(zone).date() if first else None,
        last_workout=last.astimezone(zone).date() if last else None,
    )


def _with_fewer_plans(profile: Profile) -> Profile:
    """Small enough, by the names of the plans and then by their number. The answers in About you
    stay whole: one that was cut and sent back would replace what the person wrote."""
    for longest in SHORTER:
        names = [marked(shorten(plan.name, longest)["user_text"]) for plan in profile.plans]
        plans = [
            plan.model_copy(update={"name": name})
            for plan, name in zip(profile.plans, names, strict=True)
        ]
        short = profile.model_copy(update={"plans": plans, "cut": _SHORT_NAMES})
        if fits(short):
            return short
    fewer = profile.model_copy(update={"plans": [], "cut": f"{_FEWER_PLANS} {_SHORT_NAMES}"})
    return fewer.model_copy(update={"plans": first_that_fit(plans, MOST_BYTES - size_of(fewer))})


async def get_profile() -> Profile:
    """Read this first: today's date where the person is, their units, their plans, how much they
    have trained, what they told about themselves (`about_you`), and what you may do.

    Talk to the person in their `units`. Without `active_plan_id` they follow no plan. Then read
    get_coaching_guide, before you talk about their training or a plan.
    """
    async with tool_call("get_profile", Scope.HISTORY_READ) as call:
        settings = await settings_of(call.db)
        plan = await plans.active_plan(call.db)
        planned, unchanged_sample = 0, False
        if plan is not None:
            revision = await plans.current_revision(call.db, plan)
            unchanged_sample = plans.is_unchanged_sample(plan, revision)
            doc = plans.document_of(revision)
            if doc.schedule == "weekdays":
                planned = sum(workout.weekday is not None for workout in doc.workouts)
        today = local_today(call.at, settings.timezone)
        zone = ZoneInfo(settings.timezone)
        about = await read_about(call.db, call.grant.user_id)
        answers = about_you(about, zone)
        wanted = [topic for topic in Topic if topic is not Topic.limits or about.limits_consent]
        may_edit = Scope.PLANS_WRITE in call.scopes
        since = plan.followed_since if plan else None
        profile = Profile(
            units="lb" if settings.units == "lb" else "kg",
            time_zone=settings.timezone,
            today=today,
            weekday=f"{today:%A}",
            active_plan_id=plan.id if plan else None,
            plans=await _listed_plans(call.db),
            planned_workouts_a_week=planned or None,
            followed_since=since.astimezone(zone).date() if since else None,
            is_unchanged_sample_plan=unchanged_sample,
            **dict(await _trained(call.db, zone)),
            about_you=answers,
            missing_answers=[
                topic for topic in wanted if topic not in {answer.topic for answer in answers}
            ],
            may_read_pain=await has_health_consent(call.db, call.grant.user_id),
            may_edit_plans=may_edit,
            may_log_workouts=Scope.WORKOUTS_WRITE in call.scopes,
            may_save_limits=may_edit and about.limits_consent,
            next=_READ_THE_GUIDE,
            cut=None,
        )
        return profile if fits(profile) else _with_fewer_plans(profile)


# --- Exercises ------------------------------------------------------------------------------


class ExerciseFound(BaseModel):
    slug: str = Field(description="The name the other tools take.")
    name: Words
    other_names: list[Words]
    equipment: Words
    primary_muscles: list[Words]
    secondary_muscles: list[Words]
    measure: str = Field(description="weight_reps, reps, time, distance or intervals")
    one_sided: bool = Field(description="Done one side at a time.")
    private: bool = Field(description="The person's own exercise, not one of the library.")


class ExercisesFound(BaseModel):
    exercises: list[ExerciseFound]
    cut: Cut


class Swap(BaseModel):
    slug: str
    name: str
    reason: str | None = _MAYBE


class ExerciseInFull(ExerciseFound):
    instructions: list[Words]
    cues: list[Words]
    swaps: list[Swap] = Field(description="What can be done instead, and why.")
    cut: Cut


def _found(exercise: ExerciseSummary, aliases: list[str]) -> dict[str, Any]:
    """The fields of `ExerciseFound`. The person filled in all of a private exercise, also the
    equipment and the muscles."""

    def words(value: str) -> Words:
        return marked(value) if exercise.is_custom else value

    return {
        "slug": exercise.slug,
        "name": words(exercise.name),
        "other_names": [words(alias) for alias in aliases],
        "equipment": words(exercise.equipment),
        "primary_muscles": [words(muscle) for muscle in exercise.primary_muscles],
        "secondary_muscles": [words(muscle) for muscle in exercise.secondary_muscles],
        "measure": exercise.measure,
        "one_sided": exercise.is_unilateral,
        "private": exercise.is_custom,
    }


async def known_values(
    db: AsyncSession, kind: Literal["muscle", "equipment"], wanted: str | None
) -> list[str]:
    """What the library calls the wanted muscle or equipment, whatever the case; [] for no wish.
    Something it does not have is an error that lists what there is."""
    if wanted is None:
        return []
    column = (
        func.unnest(Exercise.primary_muscles + Exercise.secondary_muscles)
        if kind == "muscle"
        else Exercise.equipment
    )
    rows = (await db.execute(select(column.label("value"), Exercise.user_id).distinct())).all()
    same = {row.value for row in rows if row.value.lower() == wanted.strip().lower()}
    if not same:
        ours = sorted({row.value for row in rows if row.user_id is None})
        raise tool_error(f"unknown_{kind}", f"Use one of these: {', '.join(ours)}.")
    return sorted(same)


async def search_exercises(
    q: Annotated[
        str | None,
        Field(max_length=200, description="A name or part of one. Small typing errors are fine."),
    ] = None,
    muscle: Annotated[
        str | None, Field(max_length=200, description='One muscle, such as "chest".')
    ] = None,
    equipment: Annotated[
        str | None, Field(max_length=200, description='One kind, such as "dumbbell".')
    ] = None,
    limit: Annotated[int, Field(ge=1, le=25, description="How many at most.")] = 10,
) -> ExercisesFound:
    """Find exercises in the library, and those the person made. Use it whenever you need an
    exercise's `slug`: every other tool takes the slug, not the name. Best matches come first.
    """
    async with tool_call("search_exercises", Scope.HISTORY_READ) as call:
        rows = await search(
            call.db,
            q=words_to_find(q or ""),
            muscles=await known_values(call.db, "muscle", muscle),
            equipment=await known_values(call.db, "equipment", equipment),
            pattern=None,
            lang=await locale_of(call.db),
            limit=limit + 1,
        )
        hits = [ExerciseFound(**_found(row, row.aliases)) for row in rows[:limit]]
        kept, cut = first_that_fit(hits), []
        if hits and not kept:
            kept = [shortened(hits[0], LIST_BYTES)]
            cut.append(_SHORTENED)
        if len(rows) > len(kept):
            cut.append("There are more. Narrow the search with q, muscle or equipment.")
        return ExercisesFound(exercises=kept, cut=" ".join(cut) or None)


async def get_exercise(
    slug: Annotated[str, Field(max_length=200, description="From search_exercises.")],
) -> ExerciseInFull:
    """One exercise in full: how to do it, what to watch for, and what can be done instead."""
    async with tool_call("get_exercise", Scope.HISTORY_READ) as call:
        try:
            row = await find_exercise(call.db, slug_to_find(slug))
        except ApiError:
            raise no_such_exercise() from None
        detail = await exercise_detail(call.db, row, await locale_of(call.db))

        def words(lines: Iterable[str]) -> list[Words]:
            return [marked(line) if detail.is_custom else line for line in lines]

        found = ExerciseInFull(
            **_found(detail, detail.aliases),
            instructions=words(detail.instructions),
            cues=words(detail.cues),
            swaps=[
                Swap(slug=swap.slug, name=swap.name, reason=swap.reason)
                for swap in detail.substitutions  # the library's own: people cannot add any
            ],
        )
        if fits(found):
            return found
        found.cut = _SHORTENED
        return shortened(found)


# --- The plan -------------------------------------------------------------------------------

_SHORTENED = "Long texts are shortened and end in an ellipsis. The person can read them in the app."
_OTHER_WORKOUTS = (
    "Only one workout, or none, is complete here. Call get_plan with this `plan_id` and a "
    "`workout_id` to read another one in full."
)

OUTLINE = "only_an_outline"
_NUMBERS = {"weight_kg", "increment_kg"}
_OURS = {"type", "kind", "schedule", "side", "start_side", "started_on"}  # a few fixed words
_SLUGS = {"exercise", "avoid", "use"}


class NamedExercise(BaseModel):
    slug: str
    name: Words


class PredictedWorkout(BaseModel):
    workout_id: Words
    seconds: int


class PlanInFull(BaseModel):
    plan_id: UUID
    followed: bool = Field(
        description="True: the person trains by this plan. False: it is another plan they have, "
        "such as a draft or an old one. Do not speak of it as what they do now."
    )
    revision_id: UUID = Field(description="Which version of the plan this is.")
    document: dict[str, Any] = Field(
        description="The plan: workouts, their sections, items and sets, each with its id. "
        "weekday 0 is Monday, rest and times are in seconds. What is empty is not there."
    )
    exercises: list[NamedExercise] = Field(
        description="The names behind the slugs of the document. A slug that is missing here is "
        "not in the library."
    )
    predicted: list[PredictedWorkout] = Field(description="How long each workout takes.")
    predicted_week_s: int = Field(description="All workouts of the plan together, in seconds.")
    cut: Cut


def id_words(value: str) -> Words:
    """Ids of the app are UUIDs, but an import can bring any text."""
    return value if str(id_of(value)) == value else marked(value)


def _for_agent(value: Any, names: dict[str, Words], key: str = "") -> Any:
    """A part of a plan, without what is empty. Every text is marked as a person's, except what
    is known to be ours."""
    if isinstance(value, dict):
        return {
            name: _for_agent(inner, names, name)
            for name, inner in value.items()
            # A warm-up without sets has to say so: left out, it means the usual ones.
            if inner not in (None, "", []) or (key, name) == ("warmup", "sets")
        }
    if isinstance(value, list):
        return [_for_agent(inner, names, key) for inner in value]
    if not isinstance(value, str) or key in _OURS:
        return value
    if key in _NUMBERS:
        return float(value)
    if key in _SLUGS:
        return _slug(value, names)
    return id_words(value) if key == "id" else marked(value)


def _outline(document: dict[str, Any], workout_id: str | None) -> dict[str, Any]:
    """Of the workouts other than this one, only which they are and when. The mark (`OUTLINE`) is
    in no plan, so an outline that is sent back cannot take the place of the whole workout."""
    kept = ("id", "name", "weekday")
    if "workouts" not in document:
        return document
    return document | {
        "workouts": [
            workout
            if workout["id"] in (workout_id, {"user_text": workout_id})
            else {key: workout[key] for key in kept if key in workout} | {OUTLINE: True}
            for workout in document["workouts"]
        ]
    }


async def get_plan(
    plan_id: Annotated[
        str | None,
        Field(
            max_length=64,
            description="Which plan, from get_profile. Leave it out for the plan the person "
            "follows.",
        ),
    ] = None,
    workout_id: Annotated[
        str | None,
        Field(
            max_length=64,
            description="Gives only this workout in full, and the others by name. For a plan that "
            "is too long for one answer.",
        ),
    ] = None,
) -> PlanInFull:
    """A plan of the person, with the time each workout is expected to take: the one they follow, or
    with `plan_id` any other they have. `followed` says which of the two it is.

    Read a plan before you talk about it, and again before you change it: it may have changed
    meanwhile.
    """
    async with tool_call("get_plan", Scope.HISTORY_READ) as call:
        if plan_id is not None:
            plan = await find_plan(call.db, plan_id)
        elif (active := await plans.active_plan(call.db)) is not None:
            plan = active
        else:
            raise tool_error(
                "no_active_plan",
                "The person follows no plan now. get_profile lists the plans they have: to read "
                "one, call get_plan with its `plan_id`. They can start to follow one in the app, "
                "under Plan.",
            )
        revision = await plans.current_revision(call.db, plan)
        doc = plans.document_of(revision)
        if workout_id is not None and workout_id not in {workout.id for workout in doc.workouts}:
            raise tool_error(
                "workout_not_found",
                "The plan has no workout with this id. Call get_plan without workout_id to see "
                "which there are.",
            )
        names = await names_of(call.db, every_slug(doc))
        prediction = await predict_plan(call.db, doc)
        document = _for_agent(doc.model_dump(mode="json"), names)
        outline = _outline(document, workout_id)
        # The first of these that fits.
        ways: list[tuple[dict[str, Any], str | None]] = [
            (outline, _OTHER_WORKOUTS),
            *(
                (shorten(outline, longest), f"{_OTHER_WORKOUTS} {_SHORTENED}")
                for longest in SHORTER
            ),
        ]
        if workout_id is None:
            ways.insert(0, (document, None))
        for shown, cut in ways:
            answer = PlanInFull(
                plan_id=plan.id,
                followed=plan.is_active,
                revision_id=revision.id,
                document=shown,
                exercises=[
                    NamedExercise(slug=slug, name=name) for slug, name in sorted(names.items())
                ],
                predicted=[
                    PredictedWorkout(workout_id=id_words(key), seconds=workout.total_s)
                    for key, workout in prediction.workouts.items()
                ],
                predicted_week_s=prediction.week_total_s,
                cut=cut,
            )
            if fits(answer):
                return answer
        raise tool_error(
            "plan_too_large",
            "This plan is too long to be read here. The person can see it in the app.",
        )


def every_slug(doc: PlanDocument) -> set[str]:
    return slugs_in(doc) | {slug for swap in doc.substitutions for slug in (swap.avoid, swap.use)}


# --- Workouts -------------------------------------------------------------------------------


SetsLeftOut = Annotated[
    int | None,
    Field(
        default=None,
        exclude_if=_left_out,
        description="Too long for one answer: this many of the last sets are missing. The person "
        "can see them in the app.",
    ),
]


class Figures(BaseModel):
    kg: float | None = _MAYBE
    reps: int | None = _MAYBE
    seconds: int | None = _MAYBE
    meters: int | None = _MAYBE


class SetDone(Figures):
    warmup: bool = Field(default=False, exclude_if=_left_out)
    side: str | None = _MAYBE
    pain: int | None = Field(default=None, exclude_if=_left_out, description="0 to 10")
    note: UserText | None = _MAYBE


class ExerciseDone(BaseModel):
    slug: Words
    name: Words | None = _MAYBE
    sets: list[SetDone] = Field(
        description="In the order done. The two sides of a one-sided set are two entries."
    )


class WorkoutDone(BaseModel):
    session_id: UUID
    date: date
    weekday: str
    workout_name: UserText
    duration_s: int | None = _MAYBE
    predicted_s: int | None = _MAYBE
    logged_by: UserText | None = Field(
        default=None,
        exclude_if=_left_out,
        description="The agent that logged it. Not there for a workout done with the app.",
    )
    exercises: list[ExerciseDone]
    sets_left_out: SetsLeftOut


class WorkoutHistory(BaseModel):
    workouts: list[WorkoutDone] = Field(description="Newest first.")
    cut: Cut


# Far enough for any workout, and never past the ends of the calendar in some time zone.
_FIRST_DAY, _LAST_DAY = date(1970, 1, 1), date(2100, 1, 1)


async def _finished_sessions(
    db: AsyncSession, zone: ZoneInfo, since: date | None, before: str | None, limit: int
) -> Sequence[Any]:
    """The newest first; two that started at the same moment by their ids, as the app lists them."""
    order = tuple_(WorkoutSession.started_at, WorkoutSession.id)
    query = select(
        WorkoutSession.id,
        WorkoutSession.workout_name,
        WorkoutSession.started_at,
        WorkoutSession.ended_at,
        WorkoutSession.logged_by,
        WorkoutSession.predicted_s,
    ).where(WorkoutSession.status == "finished")
    if since is not None:
        day = min(max(since, _FIRST_DAY), _LAST_DAY)
        query = query.where(WorkoutSession.started_at >= local_midnight(day, zone))
    if before is not None:
        last = (
            await db.execute(
                select(WorkoutSession.started_at, WorkoutSession.id).where(
                    WorkoutSession.id == id_of(before)
                )
            )
        ).first()
        if last is None:
            raise tool_error(
                "workout_not_found",
                "There is no workout with this id. `before` takes a session_id from an earlier "
                "answer.",
            )
        query = query.where(order < tuple_(last.started_at, last.id))
    query = query.order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
    return (await db.execute(query.limit(limit))).all()


def _set_done(performed: PerformedSet, with_pain: bool) -> SetDone:
    return SetDone(
        warmup=performed.kind == "warmup",
        side=performed.side,
        kg=_number(performed.weight_kg),
        reps=performed.reps,
        seconds=performed.duration_s,
        meters=performed.distance_m,
        pain=performed.pain if with_pain else None,
        note=user_text(performed.note or None),
    )


async def get_workout_history(
    since: Annotated[
        date | None, Field(description="Only workouts from this day on, as 2026-01-31.")
    ] = None,
    before: Annotated[
        str | None,
        Field(
            max_length=64,
            description="Only workouts older than this one: a session_id from an earlier answer.",
        ),
    ] = None,
    limit: Annotated[int, Field(ge=1, le=20, description="How many workouts at most.")] = 5,
) -> WorkoutHistory:
    """Finished workouts with every set as it was done, newest first: what the person did, day by
    day. For how one exercise develops, get_exercise_progress says more in less.
    """
    async with tool_call("get_workout_history", Scope.HISTORY_READ) as call:
        zone = ZoneInfo((await settings_of(call.db)).timezone)
        with_pain = await has_health_consent(call.db, call.grant.user_id)
        sessions = await _finished_sessions(call.db, zone, since, before, limit + 1)
        done: dict[UUID, list[PerformedSet]] = {row.id: [] for row in sessions[:limit]}
        # The sets as the app shows a past workout, in the same order.
        for performed in await call.db.scalars(
            select(PerformedSet)
            .where(PerformedSet.session_id.in_(done), PerformedSet.deleted.is_(False))
            .order_by(PerformedSet.started_at, PerformedSet.set_index)
        ):
            done[performed.session_id].append(performed)
        names = await names_of(call.db, {s.exercise_slug for sets in done.values() for s in sets})

        def workout(row: Any, count: int) -> WorkoutDone:
            day = row.started_at.astimezone(zone).date()
            sets = done[row.id]
            return WorkoutDone(
                session_id=row.id,
                date=day,
                weekday=f"{day:%A}",
                workout_name=marked(row.workout_name),
                duration_s=duration_s(row.started_at, row.ended_at),
                predicted_s=row.predicted_s,
                logged_by=user_text(row.logged_by),
                exercises=[
                    ExerciseDone(
                        slug=_slug(slug, names),
                        name=names.get(slug),
                        sets=[_set_done(performed, with_pain) for performed in group],
                    )
                    for (_, slug), group in group_by_item(sets[:count]).items()
                ],
                sets_left_out=max(len(sets) - count, 0) or None,
            )

        kept = first_that_fit(
            halved_to_fit(partial(workout, row), len(done[row.id])) for row in sessions[:limit]
        )
        return WorkoutHistory(
            workouts=kept,
            cut="There are older workouts. To read on, call get_workout_history again with "
            "`before` set to the session_id of the last workout here."
            if len(sessions) > len(kept)
            else None,
        )


# --- Progress -------------------------------------------------------------------------------


class LiftSession(BaseModel):
    session_id: UUID
    date: date
    estimated_max_kg: float | None = Field(
        default=None,
        exclude_if=_left_out,
        description="The estimated weight for a single rep. One-sided: of the weaker side.",
    )
    heaviest_kg: float | None = Field(
        default=None, exclude_if=_left_out, description="One-sided: of the weaker side."
    )
    personal_best: bool = Field(description="A set of this session was a new best.")
    compared_with_before: Result = Field(description="Its best set against the session before.")
    sets: list[SetDone] = Field(description="Without warm-ups.")
    sets_left_out: SetsLeftOut


class RepBestOut(BaseModel):
    reps: int
    kg: float = Field(description="The heaviest weight done for this many reps or more.")
    date: date


class NextPlate(BaseModel):
    """The next round weight the app sets the person to reach."""

    unit: Literal["kg", "lb"] = Field(description="The person's own unit, also for the weights.")
    next: float
    now: float
    to_go: float
    weeks_at_this_pace: int | None = _MAYBE


class LiftProgress(BaseModel):
    slug: Words
    name: Words | None = _MAYBE
    measure: str = Field(description="weight_reps, reps, time, distance or intervals")
    one_sided: bool
    best: Figures | None = Field(
        default=None, exclude_if=_left_out, description="The best of the whole history."
    )
    next_plate: NextPlate | None = _MAYBE
    held: Held | None = Field(
        default=None,
        exclude_if=_left_out,
        description="Why the app does not raise the weight now, so there is no next_plate: "
        "deload is a lighter week of the plan, pain is too much pain last time.",
    )
    personal_bests: int = Field(description="How many sets were a new best in these weeks.")
    rep_bests: list[RepBestOut] = Field(description="Of these weeks.")
    sessions: list[LiftSession] = Field(description="Newest first.")
    cut: Cut


def _figures(best: SetFigures | None) -> Figures | None:
    if best is None:
        return None
    return Figures(kg=_number(best.kg), reps=best.reps, seconds=best.seconds, meters=best.meters)


def _lift_session(session: SessionSets, result: Result, count: int) -> LiftSession:
    return LiftSession(
        session_id=session.session_id,
        date=session.date,
        estimated_max_kg=_number(session.e1rm_kg),
        heaviest_kg=_number(session.heaviest_kg),
        personal_best=session.record,
        compared_with_before=result,
        sets=[
            SetDone(
                side=row.side,
                kg=_number(row.weight_kg),
                reps=row.reps,
                seconds=row.duration_s,
                meters=row.distance_m,
                pain=row.pain,
            )
            for row in session.sets[:count]
        ],
        sets_left_out=max(len(session.sets) - count, 0) or None,
    )


async def get_exercise_progress(
    slug: Annotated[str, Field(max_length=200, description="From search_exercises.")],
    weeks: Annotated[int, Field(ge=1, le=52, description="How far back, this week included.")] = 12,
) -> LiftProgress:
    """How one exercise develops: every session of the last weeks with its best figures, personal
    bests, and the next weight to reach. The same figures as on the person's Progress page.
    """
    async with tool_call("get_exercise_progress", Scope.HISTORY_READ) as call:
        slug = slug_to_find(slug)
        try:
            exercise = await known_exercise(call.db, slug)
        except ApiError:
            raise no_such_exercise() from None
        with_pain = await has_health_consent(call.db, call.grant.user_id)
        log = await load_log(call.db, call.at, with_pain=with_pain)
        names = await names_of(call.db, [slug])
        page = lift_progress(log, slug, exercise, last_weeks(weeks, log.today))

        newest_first = list(zip(page.sessions, page.results, strict=True))[::-1]
        kept = first_that_fit(
            halved_to_fit(partial(_lift_session, session, result), len(session.sets))
            for session, result in newest_first
        )
        return LiftProgress(
            slug=_slug(slug, names),
            name=names.get(slug),
            measure=page.measure,
            one_sided=page.unilateral,
            best=_figures(page.best),
            next_plate=NextPlate(
                unit=log.units,
                next=float(page.goal.next),
                now=float(page.goal.now),
                to_go=float(page.goal.to_go),
                weeks_at_this_pace=page.pace_weeks,
            )
            if page.goal
            else None,
            held=page.held,
            personal_bests=page.records_count,
            rep_bests=[
                RepBestOut(reps=best.reps, kg=float(best.kg), date=best.day)
                for best in page.rep_bests
            ],
            sessions=kept,
            cut="Older sessions of these weeks are left out. get_workout_history has them: set "
            "its `before` to the session_id of the last session here."
            if len(newest_first) > len(kept)
            else None,
        )


# --- Changes of a plan ----------------------------------------------------------------------


class PlanChange(BaseModel):
    revision_id: UUID
    number: int = Field(description="1 is the plan as it was made.")
    at: datetime = Field(description="In the person's time zone.")
    by: Literal["person", "agent", "system"]
    agent: UserText | None = Field(
        default=None, exclude_if=_left_out, description="The name the agent gave itself."
    )
    reason: UserText | None = _MAYBE
    undoes_revision_id: UUID | None = _MAYBE
    what_changed: list[UserText] = Field(
        default=[],
        exclude_if=_nothing,
        description="Each thing in words. Not there for the plan as it was made, or when it is "
        "not known.",
    )


class PlanChanges(BaseModel):
    changes: list[PlanChange] = Field(description="Newest first.")
    cut: Cut


async def names_in(
    db: AsyncSession, summaries: Iterable[Sequence[ChangeLine] | None]
) -> dict[str, str]:
    """The names behind the slugs of these changes, for `in_words`."""
    slugs = {slug for lines in summaries for line in lines or () for slug in line.exercises}
    return {
        slug: name if isinstance(name, str) else name["user_text"]
        for slug, name in (await names_of(db, slugs)).items()
    }


def in_words(
    lines: Sequence[ChangeLine], names: dict[str, str], room: int = LIST_BYTES // 2
) -> list[UserText]:
    """What changed, for an agent. Marked as a whole, because names a person chose are in it.
    Where many long names would take too much room, every line is cut."""
    words = [marked(render_en(line, names)) for line in lines]
    for longest in SHORTER:
        if size_of(words) <= room:
            break
        words = shorten(words, longest)
    return words


def plan_change(revision: RevisionSummary, zone: ZoneInfo, names: dict[str, str]) -> PlanChange:
    """One change, for a list."""
    by_agent = revision.actor_kind == "agent"
    return PlanChange(
        revision_id=revision.id,
        number=revision.number,
        at=revision.created_at.astimezone(zone),
        by="agent" if by_agent else "system" if revision.actor_kind == "system" else "person",
        agent=marked(revision.actor_label) if by_agent else None,
        reason=user_text(revision.reason or None),
        undoes_revision_id=revision.undoes_revision_id,
        what_changed=in_words(revision.summary or [], names),
    )


async def list_plan_changes(
    plan_id: Annotated[str, Field(max_length=64, description="From get_profile or get_plan.")],
    limit: Annotated[int, Field(ge=1, le=20, description="How many at most.")] = 10,
    before: Annotated[
        int | None,
        Field(ge=1, le=2**31 - 1, description="Only changes with a lower `number` than this."),
    ] = None,
) -> PlanChanges:
    """Who changed a plan, what, when and why, newest first. The person can undo a change in the
    app, and you can with undo_plan_change."""
    async with tool_call("list_plan_changes", Scope.HISTORY_READ) as call:
        plan = await find_plan(call.db, plan_id)
        zone = ZoneInfo((await settings_of(call.db)).timezone)
        revisions = await plans.list_revisions(call.db, plan.id, newest=limit + 1, before=before)
        names = await names_in(call.db, [revision.summary for revision in revisions])
        kept = first_that_fit(
            plan_change(revision, zone, names) for revision in revisions[::-1][:limit]
        )
        return PlanChanges(
            changes=kept,
            cut="There are older changes. To read on, call list_plan_changes again with `before` "
            "set to the number of the last change here."
            if len(revisions) > len(kept)
            else None,
        )


def add_read_tools(server: MCPServer[Any]) -> None:
    reads = ToolAnnotations(read_only_hint=True, open_world_hint=False)
    for tool in (
        get_profile,
        search_exercises,
        get_exercise,
        get_plan,
        get_workout_history,
        get_exercise_progress,
        list_plan_changes,
    ):
        server.tool(annotations=reads)(tool)
