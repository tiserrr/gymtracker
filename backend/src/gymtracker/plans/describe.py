"""What a change did, in short lines: "Barbell Squat: rest from 2:00 to 3:00".

`describe` compares the plan before and after, not the operations. So it says what is different
now, whichever way it was done: putting a whole plan back replaces every workout, and still only
what differs is listed.

A line has a key, the workout it is about, the slugs of its exercises and the figures. It holds no
sentence. The app words it through `plan_change` in `en.json`, in the person's units, and
`render_en` words it for agents. A test keeps both sets of words the same.

Lines are stored with their revision, so a key that was used once must keep its meaning.
"""

from bisect import bisect_left
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel

from gymtracker.plans.document import (
    DistanceTarget,
    ExerciseItem,
    GroupItem,
    GroupMember,
    PlanDocument,
    RepsTarget,
    SetPrescription,
    Target,
    TimeTarget,
    Workout,
)

ChangeKey = Literal[
    # The plan itself
    "plan_renamed",
    "plan_notes",
    "plan_settings",
    "substitutions",
    # A workout
    "workout_added",
    "workout_removed",
    "workout_renamed",
    "workout_day",
    "workout_order",
    "workout_notes",
    "sections",
    # An exercise, alone or in a superset
    "exercise_added",
    "exercise_removed",
    "exercise_swapped",
    "exercise_moved",
    "exercise_moved_here",
    "sets",
    "sets_added",
    "reps",
    "target",
    "weight",
    "weight_kept",
    "rest",
    "side",
    "warmup_on",
    "warmup_off",
    "warmup",
    "progression",
    "cues",
    "notes",
    "exercise_other",
    # A superset or circuit
    "group_added",
    "group_removed",
    "group_made",
    "group_split",
    "group_kind",
    "rounds",
    # What nothing above fits, and what is too much to list
    "other",
    "more",
]
Figure = int | str | None

MOST_LINES = 40
DASH, TIMES = "\u2013", "\u00d7"  # as in the app: 6 to 8 reps, 3 sets of 8


class ChangeLine(BaseModel):
    """One thing that changed. `values` holds figures as the plan has them: kilograms, seconds,
    weekdays from 0 for Monday. Where sets differ from each other, `from` and `to` are lists, and
    `sets` names the sets when it was not all of them."""

    key: ChangeKey
    workout: str | None = None  # its name; None for the plan itself
    exercises: list[str] = []  # slugs
    values: dict[str, Figure | list[Figure]] = {}


def describe(
    before: PlanDocument, after: PlanDocument, moved: Collection[str] = ()
) -> list[ChangeLine]:
    """Every difference, by workout. Empty only when the two are the same.

    `moved` holds the ids that were moved on purpose. When two neighbours trade places, the plans
    alone do not tell which of them it was."""
    lines = [*_plan_lines(before, after), *_workouts(before, after, moved)]
    if not lines and before != after:
        lines = [ChangeLine(key="other")]
    if len(lines) > MOST_LINES:
        kept = lines[: MOST_LINES - 1]
        lines = [*kept, ChangeLine(key="more", values={"count": len(lines) - len(kept)})]
    return lines


# --- Comparing ------------------------------------------------------------------------------

Item = ExerciseItem | GroupItem


@dataclass(frozen=True)
class _Place:
    """An item, and where it is."""

    item: Item
    workout: Workout
    section_id: str


def _changed(before: BaseModel, after: BaseModel) -> set[str]:
    """The names of the fields that differ."""
    return {
        name for name in type(after).model_fields if getattr(before, name) != getattr(after, name)
    }


def _moved(before: Iterable[str], after: Iterable[str], on_purpose: Collection[str]) -> set[str]:
    """Of the ids in both lists, those that explain the new order: the ones moved on purpose if
    they do, or else as few as possible, all but the longest run that kept its order."""
    was_at = {id_: n for n, id_ in enumerate(before)}
    common = [id_ for id_ in after if id_ in was_at]
    others = [was_at[id_] for id_ in common if id_ not in on_purpose]
    if others == sorted(others) and common != sorted(common, key=was_at.__getitem__):
        return set(common) & set(on_purpose)
    # `ends[n]` is the last id of the best run of length n + 1 so far, `previous` the one before.
    ends: list[str] = []
    previous: dict[str, str | None] = {}
    for id_ in common:
        length = bisect_left(ends, was_at[id_], key=was_at.__getitem__)
        previous[id_] = ends[length - 1] if length else None
        ends[length : length + 1] = [id_]
    stayed: set[str] = set()
    last = ends[-1] if ends else None
    while last is not None:
        stayed.add(last)
        last = previous[last]
    return set(common) - stayed


def _plan_lines(before: PlanDocument, after: PlanDocument) -> Iterator[ChangeLine]:
    changed = _changed(before, after) - {"workouts"}
    if "name" in changed:
        yield ChangeLine(key="plan_renamed", values={"from": before.name, "to": after.name})
    if "notes" in changed:
        yield ChangeLine(key="plan_notes")
    if "substitutions" in changed:
        yield ChangeLine(key="substitutions")
    if changed - {"name", "notes", "substitutions"}:
        yield ChangeLine(key="plan_settings")


def _places(doc: PlanDocument) -> dict[tuple[str, str], _Place]:
    """Every item by its id and type: an id can be used again for something else."""
    return {
        (item.id, item.type): _Place(item, workout, section.id)
        for workout in doc.workouts
        for section in workout.sections
        for item in section.items
    }


def _by_workout(places: dict[tuple[str, str], _Place]) -> dict[str, list[tuple[str, str]]]:
    found: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for key, place in places.items():
        found[place.workout.id].append(key)
    return found


def _workouts(
    before: PlanDocument, after: PlanDocument, on_purpose: Collection[str]
) -> Iterator[ChangeLine]:
    old = {workout.id: workout for workout in before.workouts}
    kept = {workout.id for workout in after.workouts}
    moved = _moved(old, (workout.id for workout in after.workouts), on_purpose)
    was, now = _places(before), _places(after)
    was_in, now_in = _by_workout(was), _by_workout(now)
    for workout in after.workouts:
        name = workout.name
        same = old.get(workout.id)
        if same is None:
            yield ChangeLine(key="workout_added", workout=name)
        else:
            yield from _workout_lines(same, workout, workout.id in moved)
            yield from _come_and_gone(
                name,
                [now[key].item for key in now_in[workout.id] if key not in was],
                [was[key].item for key in was_in[workout.id] if key not in now],
                on_purpose,
            )
        reordered = _reordered_items(same, workout, on_purpose) if same else set()
        for key in now_in[workout.id]:
            if key not in was:
                continue
            place = now[key]
            yield from _place_lines(was[key], place, place.item.id in reordered)
            yield from _item_lines(name, was[key].item, place.item, on_purpose)
    for workout in before.workouts:
        if workout.id not in kept:
            yield ChangeLine(key="workout_removed", workout=workout.name)


def _workout_lines(before: Workout, after: Workout, moved: bool) -> Iterator[ChangeLine]:
    name, changed = after.name, _changed(before, after)
    if "name" in changed:
        yield ChangeLine(key="workout_renamed", workout=name, values={"from": before.name})
    if "weekday" in changed:
        days: dict[str, Any] = {"from": before.weekday, "to": after.weekday}
        yield ChangeLine(key="workout_day", workout=name, values=days)
    if moved:
        yield ChangeLine(key="workout_order", workout=name)
    if "notes" in changed:
        yield ChangeLine(key="workout_notes", workout=name)
    # A section without a name is not on the screen, only what is in it.
    if _headings(before) != _headings(after):
        yield ChangeLine(key="sections", workout=name)


def _headings(workout: Workout) -> list[tuple[str, str]]:
    return [(section.id, section.name) for section in workout.sections if section.name]


def _reordered_items(before: Workout, after: Workout, on_purpose: Collection[str]) -> set[str]:
    """Items that have another place in the section they were in before."""
    old = {section.id: section for section in before.sections}
    return {
        item_id
        for section in after.sections
        if section.id in old
        for item_id in _moved(
            (i.id for i in old[section.id].items), (i.id for i in section.items), on_purpose
        )
    }


def _place_lines(before: _Place, after: _Place, reordered: bool) -> Iterator[ChangeLine]:
    name, slugs = after.workout.name, _slugs(after.item)
    if before.workout.id != after.workout.id:
        came: dict[str, Any] = {"from": before.workout.name}
        yield ChangeLine(key="exercise_moved_here", workout=name, exercises=slugs, values=came)
    elif reordered or before.section_id != after.section_id:
        yield ChangeLine(key="exercise_moved", workout=name, exercises=slugs)


def _slugs(item: Item) -> list[str]:
    if isinstance(item, ExerciseItem):
        return [item.exercise]
    return [member.exercise for member in item.members]


def _come_and_gone(
    workout: str, new: list[Item], gone: list[Item], on_purpose: Collection[str]
) -> Iterator[ChangeLine]:
    """Items that are new in a workout, or no longer in it. A superset made of exercises that were
    there, or split into exercises, is one line, and one more for each thing that is not as it was.
    So is something put in the place of itself under a new id."""
    for key, groups, singles in (("group_made", new, gone), ("group_split", gone, new)):
        for group in [item for item in groups if isinstance(item, GroupItem)]:
            wanted = Counter(_slugs(group))
            parts: list[Item] = []
            for item in singles:
                if isinstance(item, ExerciseItem) and wanted[item.exercise] > 0:
                    wanted[item.exercise] -= 1
                    parts.append(item)
            if len(parts) < len(group.members):
                continue
            groups.remove(group)
            for part in parts:
                singles.remove(part)
            yield _group_line(key, workout, group)
            for member in group.members:
                part = next(p for p in parts if _slugs(p) == [member.exercise])
                parts.remove(part)
                yield from _member_lines(workout, group, member, part, made=key == "group_made")
    for item in list(new):
        twin = next((old for old in gone if _same_exercises(old, item)), None)
        if twin is not None:
            new.remove(item)
            gone.remove(twin)
            yield from _item_lines(workout, _under_ids_of(item, twin), item, on_purpose)
    for item in new:
        if isinstance(item, GroupItem):
            yield _group_line("group_added", workout, item)
        else:
            yield ChangeLine(key="exercise_added", workout=workout, exercises=_slugs(item))
    for item in gone:
        if isinstance(item, GroupItem):
            yield _group_line("group_removed", workout, item)
        else:
            yield ChangeLine(key="exercise_removed", workout=workout, exercises=_slugs(item))


def _same_exercises(before: Item, after: Item) -> bool:
    return before.type == after.type and _slugs(before) == _slugs(after)


def _under_ids_of(item: Item, twin: Item) -> Item:
    """The twin with the ids of the item, so that only what else differs is seen."""
    if isinstance(item, GroupItem) and isinstance(twin, GroupItem):
        pairs = zip(twin.members, item.members, strict=True)
        members = [was.model_copy(update={"id": now.id}) for was, now in pairs]
        return twin.model_copy(update={"id": item.id, "members": members})
    return twin.model_copy(update={"id": item.id})


def _member_lines(
    workout: str, group: GroupItem, member: GroupMember, part: Item, *, made: bool
) -> Iterator[ChangeLine]:
    """How an exercise differs in a superset from how it is, or was, on its own. Its sets are the
    rounds there."""
    assert isinstance(part, ExerciseItem)
    slugs, alone = [member.exercise], len(part.sets)
    was, now = (alone, group.rounds) if made else (group.rounds, alone)
    if was != now:
        yield ChangeLine(
            key="sets", workout=workout, exercises=slugs, values={"from": was, "to": now}
        )
    pairs: list[_Pair] = [
        (number, prescribed, member) if made else (number, member, prescribed)
        for number, prescribed in enumerate(part.sets, 1)
    ]
    yield from _set_lines(workout, slugs, pairs, swapped=False)


def _group_line(key: Any, workout: str, group: GroupItem) -> ChangeLine:
    return ChangeLine(
        key=key, workout=workout, exercises=_slugs(group), values={"kind": group.kind}
    )


def _item_lines(
    workout: str, before: Item, after: Item, on_purpose: Collection[str]
) -> Iterator[ChangeLine]:
    if isinstance(before, ExerciseItem) and isinstance(after, ExerciseItem):
        yield from _exercise_lines(workout, before, after)
    else:
        assert isinstance(before, GroupItem) and isinstance(after, GroupItem)  # see `_places`
        yield from _group_lines(workout, before, after, on_purpose)


def _exercise_lines(
    workout: str, before: ExerciseItem, after: ExerciseItem
) -> Iterator[ChangeLine]:
    slugs = [after.exercise]
    changed = _changed(before, after)

    def line(key: ChangeKey, **values: Any) -> ChangeLine:
        return ChangeLine(key=key, workout=workout, exercises=slugs, values=values)

    swapped = "exercise" in changed
    if swapped:
        both = [before.exercise, after.exercise]
        yield ChangeLine(key="exercise_swapped", workout=workout, exercises=both)
    if len(before.sets) != len(after.sets):
        yield line("sets", **{"from": len(before.sets), "to": len(after.sets)})
    pairs = _paired_sets(before.sets, after.sets)
    yield from _added_sets(line, pairs, after.sets)
    yield from _set_lines(workout, slugs, pairs, swapped)
    if "warmup" in changed:
        if before.warmup.enabled == after.warmup.enabled:
            yield line("warmup")
        else:
            yield line("warmup_on" if after.warmup.enabled else "warmup_off")
    if "progression" in changed:
        yield line("progression")
    if "cues" in changed:
        yield line("cues")
    if "notes" in changed:
        yield line("notes")
    rest = changed - {"exercise", "sets", "warmup", "progression", "cues", "notes"}
    if rest or _moved((s.id for s in before.sets), (s.id for s in after.sets), ()):
        yield line("exercise_other")


def _group_lines(
    workout: str, before: GroupItem, after: GroupItem, on_purpose: Collection[str]
) -> Iterator[ChangeLine]:
    slugs = _slugs(after)
    changed = _changed(before, after)
    if "kind" in changed:
        yield _group_line("group_kind", workout, after)
    for key, field in (("rounds", "rounds"), ("rest", "rest_after_round_s")):
        if field in changed:
            figures: Any = {"from": getattr(before, field), "to": getattr(after, field)}
            yield ChangeLine.model_validate(
                {"key": key, "workout": workout, "exercises": slugs, "values": figures}
            )
    old = {member.id: member for member in before.members}
    new = {member.id: member for member in after.members}
    moved = _moved(old, new, on_purpose)
    for member in after.members:
        one = [member.exercise]
        was = old.get(member.id)
        if was is None:
            yield ChangeLine(key="exercise_added", workout=workout, exercises=one)
            continue
        if member.id in moved:
            yield ChangeLine(key="exercise_moved", workout=workout, exercises=one)
        swapped = was.exercise != member.exercise
        if swapped:
            both = [was.exercise, member.exercise]
            yield ChangeLine(key="exercise_swapped", workout=workout, exercises=both)
        yield from _set_lines(workout, one, [(1, was, member)], swapped)
        if was.cues != member.cues:
            yield ChangeLine(key="cues", workout=workout, exercises=one)
    for member in before.members:
        if member.id not in new:
            gone = [member.exercise]
            yield ChangeLine(key="exercise_removed", workout=workout, exercises=gone)


# --- Sets -----------------------------------------------------------------------------------

# A set, or what an exercise of a superset does in each round.
_Prescribed = SetPrescription | GroupMember
_Pair = tuple[int, _Prescribed, _Prescribed]  # the number of the set as it is now, was, is


def _paired_sets(before: list[SetPrescription], after: list[SetPrescription]) -> list[_Pair]:
    """Each set with what it was. A set put in the place of a removed one is compared with it."""
    old = {prescribed.id: prescribed for prescribed in before}
    kept = {prescribed.id for prescribed in after}
    gone = [prescribed for prescribed in before if prescribed.id not in kept]
    pairs: list[_Pair] = []
    for number, prescribed in enumerate(after, 1):
        was = old.get(prescribed.id) or (gone.pop(0) if gone else None)
        if was is not None:
            pairs.append((number, was, prescribed))
    return pairs


def _added_sets(line: Any, pairs: list[_Pair], sets: list[SetPrescription]) -> Iterator[ChangeLine]:
    """The new sets that are not like the one before them."""
    compared = {number for number, _, _ in pairs}
    for number, prescribed in enumerate(sets, 1):
        last = sets[number - 2] if number > 1 else None
        if number in compared or (
            last and (last.target, last.weight_kg) == (prescribed.target, prescribed.weight_kg)
        ):
            continue
        yield line(
            "sets_added",
            target=_target(prescribed.target),
            weight=_plain(prescribed.weight_kg),
            sets=[number],
        )


def _set_lines(
    workout: str, slugs: list[str], pairs: Sequence[_Pair], swapped: bool
) -> Iterator[ChangeLine]:
    def line(key: ChangeKey, changed: Sequence[_Pair], show: Any) -> ChangeLine:
        values = {
            "from": _figures(show(was) for _, was, _ in changed),
            "to": _figures(show(now) for _, _, now in changed),
        }
        if len(changed) < len(pairs):
            values["sets"] = [number for number, _, _ in changed]
        return ChangeLine(key=key, workout=workout, exercises=slugs, values=values)

    targets = [pair for pair in pairs if pair[1].target != pair[2].target]
    if targets:
        if all(isinstance(p.target, RepsTarget) for pair in targets for p in pair[1:]):
            yield line("reps", targets, lambda p: _range(p.target.min, p.target.max))
        else:
            yield line("target", targets, lambda p: _target(p.target))
    # A swap takes the old exercise's weight away: that is not a change of its own.
    weights = [
        pair
        for pair in pairs
        if pair[1].weight_kg != pair[2].weight_kg and not (swapped and pair[2].weight_kg is None)
    ]
    if weights:
        yield line("weight", weights, lambda p: _plain(p.weight_kg))
    if swapped:
        kept = [now.weight_kg for _, was, now in pairs if now.weight_kg == was.weight_kg]
        if any(kept):
            stays = _figures(_plain(kg) for kg in kept if kg)
            yield ChangeLine(
                key="weight_kept", workout=workout, exercises=slugs, values={"weight": stays}
            )
    rests = [
        pair
        for pair in pairs
        if isinstance(pair[1], SetPrescription)
        and isinstance(pair[2], SetPrescription)
        and pair[1].rest_s != pair[2].rest_s
    ]
    if rests:
        yield line("rest", rests, lambda p: p.rest_s)
    if any(was.side != now.side for _, was, now in pairs):
        yield ChangeLine(key="side", workout=workout, exercises=slugs)


def _figures(values: Iterable[Figure]) -> list[Figure]:
    """One figure when all sets have the same."""
    found = list(values)
    return found[:1] if len(set(found)) == 1 else found


def _plain(kg: Any) -> str | None:
    """62.500 as 62.5, 60 as 60."""
    return None if kg is None else f"{kg.normalize():f}"


def _range(low: int, high: int) -> str:
    return str(low) if low == high else f"{low}{DASH}{high}"


def _target(target: Target) -> str:
    """As the app writes it (`figures` in `en.json`)."""
    if isinstance(target, RepsTarget):
        return f"{_range(target.min, target.max)} reps"
    if isinstance(target, TimeTarget):
        return f"{_range(target.min_s, target.max_s)} s"
    if isinstance(target, DistanceTarget):
        return f"{target.meters} m"
    return f"{target.rounds} {TIMES} {target.work_s} s / {target.easy_s} s"


# --- Words ----------------------------------------------------------------------------------

# The same as `plan_change` in `en.json`, which has {{name}} for {name}.
TEMPLATES = {
    "plan_renamed": "Plan renamed from {from} to {to}",
    "plan_notes": "Plan notes changed",
    "plan_settings": "Plan settings changed",
    "substitutions": "Substitutions changed",
    "workout_added": "Workout added",
    "workout_removed": "Workout removed",
    "workout_renamed": "Renamed from {from}",
    "workout_day": "Moved from {from} to {to}",
    "workout_order": "Moved to another place in the plan",
    "workout_notes": "Notes changed",
    "sections": "Sections changed",
    "exercise_added": "{exercise} added",
    "exercise_removed": "{exercise} removed",
    "exercise_swapped": "{from} swapped for {to}",
    "exercise_moved": "{exercise} moved",
    "exercise_moved_here": "{exercise} moved here from {from}",
    "sets": "{exercise}: sets from {from} to {to}",
    "sets_added": "{exercise}: added {target}, weight {weight}",
    "reps": "{exercise}: reps from {from} to {to}",
    "target": "{exercise}: target from {from} to {to}",
    "weight": "{exercise}: weight from {from} to {to}",
    "weight_kept": "{exercise}: still has the weight planned before, {weight}",
    "rest": "{exercise}: rest from {from} to {to}",
    "side": "{exercise}: sides changed",
    "warmup_on": "{exercise}: warm-up on",
    "warmup_off": "{exercise}: warm-up off",
    "warmup": "{exercise}: warm-up changed",
    "progression": "{exercise}: progression changed",
    "cues": "{exercise}: cues changed",
    "notes": "{exercise}: notes changed",
    "exercise_other": "{exercise}: other details changed",
    "group_added": "{exercise} added as a {kind}",
    "group_removed": "{exercise} removed",
    "group_made": "{exercise} made a {kind}",
    "group_split": "{exercise}: {kind} split",
    "group_kind": "{exercise} is now a {kind}",
    "rounds": "{exercise}: rounds from {from} to {to}",
    "other": "Other details changed",
    "more_one": "And {count} more change",
    "more_other": "And {count} more changes",
    # Around a line, and in the place of a figure
    "in_set": "{text} (set {sets})",
    "in_sets": "{text} (sets {sets})",
    "superset": "superset",
    "circuit": "circuit",
    "no_day": "no fixed day",
    "no_weight": "none",
}
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def render_en(line: ChangeLine, names: Mapping[str, str]) -> str:
    """The line in English, with its workout in front. Weights in kilograms. A slug that is not in
    `names` stands for itself. The result holds names a person chose."""
    shown = [names.get(slug, slug) for slug in line.exercises]
    words: dict[str, Any] = {"exercise": " + ".join(shown)}
    if line.key == "exercise_swapped":
        words |= {"from": shown[0], "to": shown[1]}
    for name, value in line.values.items():
        figures = value if isinstance(value, list) else [value]
        words[name] = ", ".join(_word(line.key, name, figure) for figure in figures)
    key = line.key if line.key != "more" else f"more_{'one' if words['count'] == '1' else 'other'}"
    text = TEMPLATES[key].format_map(words)
    numbers = line.values.get("sets")
    if isinstance(numbers, list):
        text = TEMPLATES["in_set" if len(numbers) == 1 else "in_sets"].format(
            text=text, sets=words["sets"]
        )
    return f"{line.workout}: {text}" if line.workout else text


def _word(key: ChangeKey, name: str, figure: Figure) -> str:
    if name == "sets":
        return str(figure)
    if key == "workout_day":
        return TEMPLATES["no_day"] if figure is None else _WEEKDAYS[int(figure)]
    if key == "weight" or name == "weight":
        return TEMPLATES["no_weight"] if figure is None else f"{figure} kg"
    if key == "rest":
        return f"{int(figure or 0) // 60}:{int(figure or 0) % 60:02}"
    return str(figure)
