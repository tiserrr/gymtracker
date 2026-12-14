"""The plan document: everything about one plan revision, as one validated JSON document.

A plan is stored as a whole (one document per revision), never as rows per exercise. Every
element that can be edited on its own carries a string `id` (a uuid made by the client or the
server) so edits can address it instead of using list positions. Ids are unique across the
whole document.

Number formats in JSON: weights and increments are `Decimal` and travel as strings ("62.5") so
no float rounding ever touches them; everything else is a plain number.

Every model forbids unknown fields, so a typo from a client or an agent is an error, not data
that silently disappears.
"""

from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

# The plan itself is addressed by this id in plan operations, so no element may use it.
PLAN_ID = "plan"

Side = Literal["each", "left", "right"]
# kg with up to 3 decimals: matches the NUMERIC(7,3) column weights use everywhere (spec §9.3).
Kilograms = Annotated[Decimal, Field(ge=0, max_digits=7, decimal_places=3)]
Id = Annotated[str, Field(min_length=1, max_length=64)]


class Model(BaseModel):
    """Base for every plan model: unknown fields are errors."""

    model_config = ConfigDict(extra="forbid")


# --- Targets: what one set asks for -------------------------------------------------------


class RepsTarget(Model):
    """A rep range, e.g. 6-8. For a fixed count use min == max."""

    kind: Literal["reps"] = "reps"
    min: int = Field(ge=1, le=200)
    max: int = Field(ge=1, le=200)

    @model_validator(mode="after")
    def _min_not_above_max(self) -> Self:
        if self.min > self.max:
            raise ValueError("min must not be greater than max")
        return self


class TimeTarget(Model):
    """A timed hold or effort, e.g. 30-40 s."""

    kind: Literal["time"] = "time"
    min_s: int = Field(ge=1, le=7200)
    max_s: int = Field(ge=1, le=7200)

    @model_validator(mode="after")
    def _min_not_above_max(self) -> Self:
        if self.min_s > self.max_s:
            raise ValueError("min_s must not be greater than max_s")
        return self


class DistanceTarget(Model):
    """A distance, e.g. 250 m. `estimated_s` lets time prediction know how long it takes."""

    kind: Literal["distance"] = "distance"
    meters: int = Field(ge=1, le=100_000)
    estimated_s: int | None = Field(default=None, ge=1, le=36_000)


class IntervalTarget(Model):
    """A work/easy pattern, e.g. 6 rounds of 20 s hard and 40 s easy, done as one set."""

    kind: Literal["intervals"] = "intervals"
    rounds: int = Field(ge=1, le=100)
    work_s: int = Field(ge=1, le=3600)
    easy_s: int = Field(ge=0, le=3600)


Target = Annotated[
    RepsTarget | TimeTarget | DistanceTarget | IntervalTarget, Field(discriminator="kind")
]


# --- Exercise items -----------------------------------------------------------------------


class SetPrescription(Model):
    """One planned set. `side` None means both sides at once (or no sides at all).

    One-sided work uses the side to count per side: right 4, left 3 is three "each" sets plus
    one "right" set. Rest is the pause after this set.
    """

    id: Id
    target: Target
    weight_kg: Kilograms | None = None
    rest_s: int = Field(default=60, ge=0, le=900)
    side: Side | None = None


class WarmupStep(Model):
    """One warm-up set: a percentage of the first working weight, for some reps."""

    percent: int = Field(ge=10, le=95)
    reps: int = Field(ge=1, le=30)


class WarmupConfig(Model):
    """Automatic warm-up sets before the working sets. Off unless the plan asks for it."""

    enabled: bool = False
    sets: list[WarmupStep] = Field(default_factory=lambda: [WarmupStep(percent=40, reps=10)])


class ProgressionRule(Model):
    """How the weight goes up: "double" (reps first, then weight) or "none"."""

    kind: Literal["double", "none"] = "double"
    increment_kg: Kilograms | None = Field(default=None, gt=0)
    hold_if_pain_at_least: int = Field(default=4, ge=0, le=10)


class ExerciseItem(Model):
    """One exercise in a section, with its planned sets."""

    type: Literal["exercise"] = "exercise"
    id: Id
    exercise: str = Field(min_length=1, max_length=120)  # exercise slug
    sets: list[SetPrescription]
    warmup: WarmupConfig = Field(default_factory=WarmupConfig)
    progression: ProgressionRule = Field(default_factory=ProgressionRule)
    seconds_per_rep: float | None = Field(default=None, gt=0, le=60)  # for time prediction
    tempo: str | None = Field(default=None, max_length=20)  # display only, e.g. "3-2-3"
    start_side: Literal["left", "right"] | None = None
    cues: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=2000)
    protects: list[str] = Field(default_factory=list)  # body areas this exercise looks after


class GroupMember(Model):
    """One exercise inside a superset or circuit: a single target per round."""

    id: Id
    exercise: str = Field(min_length=1, max_length=120)
    target: Target
    weight_kg: Kilograms | None = None
    side: Side | None = None
    cues: str = Field(default="", max_length=2000)


class GroupItem(Model):
    """Exercises done back to back for several rounds, with rest after each round."""

    type: Literal["group"] = "group"
    id: Id
    kind: Literal["superset", "circuit"]
    rounds: int = Field(ge=1, le=20)
    rest_after_round_s: int = Field(ge=0, le=900)
    members: list[GroupMember] = Field(min_length=2, max_length=8)


Item = Annotated[ExerciseItem | GroupItem, Field(discriminator="type")]


# --- Structure ----------------------------------------------------------------------------


class Section(Model):
    """A named part of a workout ("Warm-up", "Main"). `name` None: one unnamed block, no header."""

    id: Id
    name: str | None = Field(default=None, max_length=80)
    items: list[Item] = Field(default_factory=list)


class Workout(Model):
    """One session type (e.g. "Day A"). `weekday` is 0 = Monday to 6 = Sunday, or None."""

    id: Id
    name: str = Field(min_length=1, max_length=80)
    weekday: int | None = Field(default=None, ge=0, le=6)
    notes: str = Field(default="", max_length=20_000)
    sections: list[Section] = Field(default_factory=list)


class Deload(Model):
    """A lighter week every N weeks: working sets are multiplied by `set_factor`."""

    every_weeks: int = Field(ge=2, le=16)
    set_factor: float = Field(default=0.5, gt=0, le=1)


class RampStep(Model):
    """Ramp-up after a break: until this week, train at this percent of the full weight.

    Stored and shown only; stage 1 does not apply it to suggestions.
    """

    until_week: int = Field(ge=1, le=52)
    percent: int = Field(ge=10, le=100)


class PlanSubstitution(Model):
    """An exercise to avoid (a slug or free text), what to do instead, and why."""

    avoid: str = Field(min_length=1, max_length=200)
    use: str = Field(min_length=1, max_length=120)  # exercise slug
    reason: str = Field(max_length=2000)


class PlanDocument(Model):
    """A whole plan. "weekdays" workouts have fixed days; "rotation" means do the next one."""

    name: str = Field(min_length=1, max_length=80)
    notes: str = Field(default="", max_length=20_000)  # markdown: rest days, stop signals, ...
    schedule: Literal["weekdays", "rotation"]
    started_on: date | None = None
    deload: Deload | None = None
    ramp_up: list[RampStep] = Field(default_factory=list)
    substitutions: list[PlanSubstitution] = Field(default_factory=list)
    workouts: list[Workout] = Field(default_factory=list)

    @model_validator(mode="after")
    def _ids_are_unique(self) -> Self:
        seen: set[str] = set()
        for element_id in self._all_ids():
            if element_id == PLAN_ID:
                raise ValueError(f"The id {PLAN_ID!r} is reserved for the plan itself")
            if element_id in seen:
                raise ValueError(f"Duplicate id: {element_id}")
            seen.add(element_id)
        return self

    @model_validator(mode="after")
    def _weekdays_are_unique(self) -> Self:
        if self.schedule != "weekdays":
            return self
        days = [w.weekday for w in self.workouts if w.weekday is not None]
        if len(days) != len(set(days)):
            raise ValueError("Two workouts share a weekday")
        return self

    def _all_ids(self) -> list[str]:
        ids: list[str] = []
        for workout in self.workouts:
            ids.append(workout.id)
            for section in workout.sections:
                ids.append(section.id)
                for item in section.items:
                    ids.append(item.id)
                    if isinstance(item, ExerciseItem):
                        ids.extend(s.id for s in item.sets)
                    else:
                        ids.extend(m.id for m in item.members)
        return ids


def plan_document_json_schema() -> dict[str, Any]:
    """The JSON schema of a plan document; the frontend types are generated from it."""
    return PlanDocument.model_json_schema()
