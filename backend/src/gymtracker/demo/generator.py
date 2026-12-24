"""The invented training history every demo account starts with.

`build_demo_history` is pure: the same `today` and `seed` always give the same plan, sessions
and sets, and nothing is read from the database or the clock. Dates are relative to `today`,
so the demo always looks like the last 12 weeks.

It plays the part of a user who follows the plan: for each session it asks the same functions
the app uses (`suggest` for the weights and reps, `compute_warmups`, `predict_workout`) what to
do, then "performs" it with a little human noise (a missed rep now and then, a mild pain
score, a pace within 12% of the prediction). So the charts rise the way a real log would, and
the data is shaped exactly like what the phone syncs.

Everything here is invented. The plan is `data/demo-plan.json`: the reference full-body plan
with its own name, with its Day A squat also added to Day B and Day C (so the main lift has
a point in nearly every session, which makes a convincing chart).
"""

import json
import random
from collections.abc import Iterable
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from importlib import resources
from typing import Literal
from uuid import UUID, uuid5

from pydantic import BaseModel

from gymtracker.plans.document import (
    DistanceTarget,
    ExerciseItem,
    GroupItem,
    PlanDocument,
    RepsTarget,
    SetPrescription,
    Side,
    TimeTarget,
    Workout,
)
from gymtracker.progress.facts import LastSetOut
from gymtracker.training.prediction import (
    WARMUP_REPS,
    WARMUP_REST_S,
    PredictionSettings,
    predict_workout,
    work_seconds,
)
from gymtracker.training.progression import SetSuggestion, Suggestion, suggest
from gymtracker.training.warmup import WarmupSet, compute_warmups
from gymtracker.workouts.planned import is_deload_week, planned_items
from gymtracker.workouts.prepare import LastSession, deloaded, for_progression
from gymtracker.workouts.sync import SessionUpsert, SetUpsert

WEEKS = 12
ATTENDANCE = 0.9
START_HOUR_UTC = 18  # "after work"; the demo user's time zone is UTC
SPEED_RANGE = (0.88, 1.12)  # actual time / predicted time, per session (spec: within 15%)
PAIN_CHANCE = 0.04  # per loaded rep set; always 1 to 3, never enough to stop progression
NOTE_CHANCE = 0.015
DEFAULT_STEP = Decimal("2.5")
WARMUP_STEP = Decimal("2.5")
# Dumbbells go up by 2; cables and the rest by 2.5. A rule's own `increment_kg` wins.
STEPS = {"side_lateral_raise": Decimal(2)}
PREDICTION_SETTINGS = PredictionSettings(seconds_per_rep=3.0, setup_s=60)
# Fixed namespace for the ids; a demo account passes its own id so that two demos never share one.
HalfSide = Literal["left", "right"] | None
ID_NAMESPACE = UUID("6f1b1c0e-5a0d-4d57-9a55-3a2d2b6f0a11")
NOTES = ("Felt strong today", "Slept badly, kept it easy", "Good depth on every rep", "Slow tempo")


class DemoData(BaseModel):
    plan: PlanDocument
    sessions: list[
        SessionUpsert
    ]  # oldest first; `plan_id` and `plan_revision_id` are for the caller
    sets: list[SetUpsert]


def load_demo_plan() -> PlanDocument:
    raw = resources.files("gymtracker.demo").joinpath("data/demo-plan.json").read_text("utf-8")
    return PlanDocument.model_validate(json.loads(raw))


def build_demo_history(*, today: date, seed: int = 7, owner: UUID | None = None) -> DemoData:
    """Twelve weeks of sessions that end yesterday. `owner` only changes the ids."""
    rng = random.Random(seed)
    namespace = owner or ID_NAMESPACE
    first_day = today - timedelta(weeks=WEEKS)
    plan = load_demo_plan()
    # Week 1 of the plan starts on the first Monday of the history, so the deload week lands
    # in the middle of it (the plan deloads every 7th week).
    plan = plan.model_copy(
        update={"started_on": first_day + timedelta(days=-first_day.weekday() % 7)}
    )
    by_weekday = {w.weekday: w for w in plan.workouts}
    slots = [
        (day, by_weekday[day.weekday()])
        for day in (first_day + timedelta(days=n) for n in range((today - first_day).days))
        if day.weekday() in by_weekday
    ]
    missed = set(rng.sample(range(len(slots)), k=round(len(slots) * (1 - ATTENDANCE))))

    sessions: list[SessionUpsert] = []
    sets: list[SetUpsert] = []
    last_time: dict[str, LastSession] = {}  # per exercise slug, what the previous session did
    for number, (day, workout) in enumerate(
        slot for n, slot in enumerate(slots) if n not in missed
    ):
        session_id = uuid5(namespace, f"session/{number}")
        performed = _Session(rng, plan, workout, day, last_time, session_id, namespace, number)
        session, session_sets = performed.run()
        sessions.append(session)
        sets.extend(session_sets)
    return DemoData(plan=plan, sessions=sessions, sets=sets)


class _Session:
    """One workout being "done": walks the plan, keeping a running clock."""

    def __init__(
        self,
        rng: random.Random,
        plan: PlanDocument,
        workout: Workout,
        day: date,
        last_time: dict[str, LastSession],
        session_id: UUID,
        namespace: UUID,
        number: int,
    ) -> None:
        self.rng = rng
        self.plan = plan
        self.workout = workout
        self.day = day
        self.last_time = last_time
        self.session_id = session_id
        self.namespace = namespace
        self.number = number
        self.speed = rng.uniform(*SPEED_RANGE)
        started = datetime.combine(day, time(START_HOUR_UTC), tzinfo=UTC)
        self.started_at = started + timedelta(minutes=rng.randint(-30, 30))
        self.clock = self.started_at
        self.sets: list[SetUpsert] = []

    # --- Orchestration -------------------------------------------------------------------

    def run(self) -> tuple[SessionUpsert, list[SetUpsert]]:
        deload = is_deload_week(self.plan, self.day)
        factor = self.plan.deload.set_factor if self.plan.deload else 0.5
        todays = deloaded(self.workout, factor) if deload else self.workout
        suggestions = self._suggestions(deload, factor)
        warmups = self._warmups(suggestions)

        for section in todays.sections:
            for item in section.items:
                if isinstance(item, ExerciseItem):
                    self._exercise(section.id, item, suggestions, warmups.get(item.id, []))
                else:
                    self._group(section.id, item, suggestions)

        predicted = predict_workout(
            todays,
            settings=PREDICTION_SETTINGS,
            warmup_counts={item_id: len(found) for item_id, found in warmups.items()},
            corrections={},
        )
        session = SessionUpsert(
            id=self.session_id,
            workout_id=self.workout.id,
            workout_name=self.workout.name,
            snapshot=todays,
            status="finished",
            started_at=self.started_at,
            ended_at=self.clock,
            predicted_s=predicted.total_s,
            client_updated_at=self.clock,
        )
        self._remember()
        return session, self.sets

    def _suggestions(self, deload: bool, factor: float) -> dict[str, Suggestion]:
        """What the app would suggest for every exercise (and group member) today."""
        found: dict[str, Suggestion] = {}
        for planned in planned_items(self.workout):
            last = self.last_time.get(planned.slug)
            pains = [s.pain for s in last.sets if s.pain is not None] if last else []
            found[planned.item_id] = suggest(
                planned.rule,
                planned.sets,
                for_progression(last) if last else None,
                last_max_pain=max(pains, default=None),
                step=STEPS.get(planned.slug, DEFAULT_STEP),
                deload_week=deload,
                set_factor=factor,
            )
        return found

    def _warmups(self, suggestions: dict[str, Suggestion]) -> dict[str, list[WarmupSet]]:
        """Warm-up sets for the items that ask for them (only exercise items can)."""
        found: dict[str, list[WarmupSet]] = {}
        for planned in planned_items(self.workout):
            if planned.warmup is None or not planned.warmup.enabled:
                continue
            last = self.last_time.get(planned.slug)
            heaviest = max((s.kg for s in last.sets if s.kg), default=None) if last else None
            computed = compute_warmups(
                planned.warmup,
                working_kg=heaviest or _first_weight(s.weight_kg for s in planned.sets),
                first_working_kg=_first_weight(s.kg for s in suggestions[planned.item_id].sets),
                step=WARMUP_STEP,
            )
            # The invented visitor logs a warm-up only when the app gave it a weight.
            found[planned.item_id] = [w for w in computed if w.kg is not None]
        return found

    # --- Doing the items -----------------------------------------------------------------

    def _exercise(
        self,
        section_id: str,
        item: ExerciseItem,
        suggestions: dict[str, Suggestion],
        warmups: list[WarmupSet],
    ) -> None:
        spr = item.seconds_per_rep if item.seconds_per_rep is not None else 3.0
        self._wait(PREDICTION_SETTINGS.setup_s)
        for index, warmup in enumerate(warmups):
            span = self._scaled(round(WARMUP_REPS * spr))
            self._add(
                item.id, section_id, item.exercise, index, "warmup", None,
                span, weight=warmup.kg, reps=warmup.reps,
            )  # fmt: skip
            self._wait(WARMUP_REST_S)
        chosen = suggestions[item.id].sets
        for index, prescription in enumerate(item.sets):
            last_set = index == len(item.sets) - 1
            rest = None if last_set else self._scaled(prescription.rest_s)
            planned = chosen[min(index, len(chosen) - 1)]
            self._working_set(
                item.id, section_id, item.exercise, index, prescription, planned, spr, rest
            )
            if rest is not None:
                self._pass(rest)

    def _group(self, section_id: str, item: GroupItem, suggestions: dict[str, Suggestion]) -> None:
        self._wait(PREDICTION_SETTINGS.setup_s)
        for round_index in range(item.rounds):
            last_round = round_index == item.rounds - 1
            rest = None if last_round else self._scaled(item.rest_after_round_s)
            for position, member in enumerate(item.members):
                chosen = suggestions[member.id].sets
                prescription = SetPrescription(
                    id=member.id, target=member.target, weight_kg=member.weight_kg,
                    rest_s=0, side=member.side,
                )  # fmt: skip
                self._working_set(
                    member.id, section_id, member.exercise, round_index, prescription,
                    chosen[min(round_index, len(chosen) - 1)], 3.0,
                    rest if position == len(item.members) - 1 else None,
                )  # fmt: skip
            if rest is not None:
                self._pass(rest)

    def _working_set(
        self,
        item_id: str,
        section_id: str,
        slug: str,
        index: int,
        prescription: SetPrescription,
        planned: SetSuggestion,
        spr: float,
        rest: int | None,
    ) -> None:
        """A set (two for "each side": left, then right), following the suggestion."""
        target = prescription.target
        for side in _halves(prescription.side):
            span = self._scaled(work_seconds(target, spr))
            reps = duration_s = distance_m = None
            if isinstance(target, RepsTarget):
                reps = self._reps_done(planned.reps or target.min, index)
            elif isinstance(target, TimeTarget):
                span = duration_s = min(target.max_s, max(target.min_s, span))
            elif isinstance(target, DistanceTarget):
                distance_m, duration_s = target.meters, span
            else:  # intervals: the whole pattern is one set
                duration_s = span
            loaded = planned.kg is not None and planned.kg > 0 and reps is not None
            pain = self.rng.randint(1, 3) if loaded and self.rng.random() < PAIN_CHANCE else None
            note = self.rng.choice(NOTES) if self.rng.random() < NOTE_CHANCE else None
            # Rest comes once per set: after the right half of a two-sided set.
            rest_after = rest if side != "left" or prescription.side != "each" else None
            self._add(
                item_id, section_id, slug, index, "working", side, span,
                weight=planned.kg, reps=reps, duration_s=duration_s, distance_m=distance_m,
                pain=pain, note=note, rest=rest_after,
            )  # fmt: skip

    def _reps_done(self, planned: int, index: int) -> int:
        """The suggested reps, or a rep or two short: later sets tire, so they miss more."""
        miss_chance = 0.08 + 0.07 * min(index, 3)
        roll = self.rng.random()
        short = 2 if roll < miss_chance / 3 else 1 if roll < miss_chance else 0
        return max(1, planned - short)

    # --- Bookkeeping ---------------------------------------------------------------------

    def _scaled(self, seconds: float) -> int:
        """A planned duration at this session's pace."""
        return round(seconds * self.speed)

    def _wait(self, seconds: float) -> None:
        """Planned setup or rest time: the clock moves on at this session's pace."""
        self._pass(self._scaled(seconds))

    def _pass(self, seconds: int) -> None:
        self.clock += timedelta(seconds=seconds)

    def _add(
        self,
        item_id: str,
        section_id: str,
        slug: str,
        index: int,
        kind: Literal["warmup", "working"],
        side: HalfSide,
        span: int,
        *,
        weight: Decimal | None = None,
        reps: int | None = None,
        duration_s: int | None = None,
        distance_m: int | None = None,
        pain: int | None = None,
        note: str | None = None,
        rest: int | None = None,
    ) -> None:
        started = self.clock
        self._pass(span)
        self.sets.append(
            SetUpsert(
                id=uuid5(self.namespace, f"set/{self.number}/{len(self.sets)}"),
                session_id=self.session_id,
                item_id=item_id,
                section_id=section_id,
                exercise_slug=slug,
                set_index=index,
                kind=kind,
                side=side,
                weight_kg=weight,
                reps=reps,
                duration_s=duration_s,
                distance_m=distance_m,
                pain=pain,
                note=note,
                rest_taken_s=rest,
                started_at=started,
                completed_at=self.clock,
                client_updated_at=self.clock,
            )
        )

    def _remember(self) -> None:
        """What each exercise did today becomes "last time" for the next session."""
        today: dict[str, list[LastSetOut]] = {}
        for performed in self.sets:
            if performed.kind != "working":
                continue
            today.setdefault(performed.exercise_slug, []).append(
                LastSetOut(
                    set_index=performed.set_index,
                    kg=performed.weight_kg,
                    reps=performed.reps,
                    side=performed.side,
                    duration_s=performed.duration_s,
                    distance_m=performed.distance_m,
                    pain=performed.pain,
                )
            )
        for slug, found in today.items():
            self.last_time[slug] = LastSession(date=self.day, sets=found)


def _halves(side: Side | None) -> list[HalfSide]:
    """A set on "each" side is done twice, left then right; any other set once."""
    if side == "each":
        return ["left", "right"]
    return [side]


def _first_weight(values: Iterable[Decimal | None]) -> Decimal | None:
    return next((kg for kg in values if kg is not None and kg > 0), None)
