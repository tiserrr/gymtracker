import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  addExercise,
  addExerciseToWorkout,
  addSubstitution,
  copyItem,
  dropExercise,
  editTarget,
  moveItem,
  newId,
  pairAsSuperset,
  splitGroup,
  supersetPartner,
  swapExercise,
  removeSubstitution,
  addSet,
  addWorkout,
  applyOps,
  move,
  type PlanDocument,
  removeEntity,
  toggleWarmup,
  update,
  updateSet,
  withIds,
} from "./ops";

function doc(): PlanDocument {
  return {
    name: "Invented plan",
    notes: "",
    schedule: "weekdays",
    workouts: [
      {
        id: "w-1",
        name: "Monday",
        notes: "",
        weekday: 0,
        sections: [
          {
            id: "s-1",
            name: null,
            items: [
              exerciseItem("i-1", "bench_press", [
                repsSet("p1", 90),
                repsSet("p2", 120, { weight_kg: "52.500" }),
              ]),
              exerciseItem("i-2", "leg_curl", [repsSet("p3", 60)]),
            ],
          },
        ],
      },
    ],
  };
}

test("addSet copies last set with new id", () => {
  const op = addSet(doc(), "i-1");
  expect(op).toMatchObject({ op: "insert", parent_id: "i-1", index: 2 });
  const entity = op.entity as Record<string, unknown>;
  expect(entity).toMatchObject({ rest_s: 120, weight_kg: "52.500", target: { kind: "reps" } });
  expect(entity.id).not.toBe("p2");
  expect(String(entity.id)).toMatch(/^[0-9a-f-]{36}$/);
});

test("toggleWarmup turns the default 40% × 10 warm-up on and off", () => {
  const on = toggleWarmup(doc(), "i-1", false);
  expect(on).toEqual({
    op: "update",
    id: "i-1",
    fields: { warmup: { enabled: true, sets: [{ percent: 40, reps: 10 }] } },
  });
  const after = applyOps(doc(), [on]);
  expect(toggleWarmup(after, "i-1", false).fields).toEqual({
    warmup: { enabled: false, sets: [{ percent: 40, reps: 10 }] },
  });
});

test("toggleWarmup extra adds 80% × 6 step", () => {
  const op = toggleWarmup(doc(), "i-1", true);
  expect(op.fields).toEqual({
    warmup: {
      enabled: true,
      sets: [
        { percent: 40, reps: 10 },
        { percent: 80, reps: 6 },
      ],
    },
  });
  // Asked again, it takes the heavier step away.
  const after = applyOps(doc(), [op]);
  expect(toggleWarmup(after, "i-1", true).fields).toEqual({
    warmup: { enabled: true, sets: [{ percent: 40, reps: 10 }] },
  });
});

test("move builds MoveOp", () => {
  expect(move("i-2", "s-1", 0)).toEqual({ op: "move", id: "i-2", parent_id: "s-1", index: 0 });
});

test("addExercise inserts three sets of 8–12 with 90 s rest", () => {
  const op = addExercise("s-1", "lat_pulldown", 1);
  expect(op).toMatchObject({ op: "insert", parent_id: "s-1", index: 1 });
  const entity = op.entity as { type: string; exercise: string; sets: unknown[] };
  expect(entity.type).toBe("exercise");
  expect(entity.exercise).toBe("lat_pulldown");
  expect(entity.sets).toHaveLength(3);
  expect(entity.sets[0]).toMatchObject({ rest_s: 90, target: { kind: "reps", min: 8, max: 12 } });
});

test("addWorkout picks the first free weekday and brings one unnamed section", () => {
  const op = addWorkout(doc(), "Wednesday workout");
  const entity = op.entity as { weekday: number; sections: { name: null }[] };
  expect(op).toMatchObject({ op: "insert", parent_id: "plan", index: 1 });
  expect(entity.weekday).toBe(1);
  expect(entity.sections).toHaveLength(1);
  expect(entity.sections[0]!.name).toBeNull();
});

test("applyOps inserts, updates, moves and deletes by id like the server", () => {
  const result = applyOps(doc(), [
    addSet(doc(), "i-1"),
    updateSet("p1", { rest_s: 75 }),
    move("i-2", "s-1", 0),
    removeEntity("p2"),
  ]);
  const items = result.workouts![0]!.sections![0]!.items!;
  expect(items.map((i) => i.id)).toEqual(["i-2", "i-1"]);
  const bench = items[1]!;
  if (bench.type !== "exercise") throw new Error("expected an exercise");
  expect(bench.sets.map((s) => s.rest_s)).toEqual([75, 120]);
  // The original is never changed.
  expect(doc().workouts![0]!.sections![0]!.items!).toHaveLength(2);
});

test("applyOps throws on an id the plan has already, like the server", () => {
  const added = addExercise("s-1", "leg_press", 0, "new");
  const after = applyOps(doc(), [added]);
  expect(() => applyOps(after, [added])).toThrow("duplicate_id");
});

test("applyOps throws on an unknown id, so an optimistic edit never half-applies", () => {
  expect(() => applyOps(doc(), [removeEntity("nope")])).toThrow("unknown_id");
});

test("addExerciseToWorkout appends to the workout's last section", () => {
  const ops = addExerciseToWorkout(doc(), "w-1", "lat_pulldown", "new-item");
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ op: "insert", parent_id: "s-1", index: 2 });
  expect((ops[0] as unknown as { entity: { id: string } }).entity.id).toBe("new-item");
});

test("addExerciseToWorkout gives a workout with no sections an unnamed one first", () => {
  const plan = doc();
  plan.workouts!.push({ id: "w-2", name: "Empty", notes: "", weekday: 2, sections: [] });
  const ops = addExerciseToWorkout(plan, "w-2", "lat_pulldown", "new-item");
  const after = applyOps(plan, ops);
  const sections = after.workouts![1]!.sections!;
  expect(sections).toHaveLength(1);
  expect(sections[0]!.name).toBeNull();
  expect(sections[0]!.items!.map((i) => i.id)).toEqual(["new-item"]);
});

test("addExerciseToWorkout does nothing for a workout that is gone", () => {
  expect(addExerciseToWorkout(doc(), "nope", "lat_pulldown", "x")).toEqual([]);
});

function twoSections(): PlanDocument {
  const plan = doc();
  plan.workouts![0]!.sections!.push({
    id: "s-2",
    name: "Finisher",
    items: [exerciseItem("i-3", "bike", [repsSet("p9", 60)])],
  });
  return plan;
}

test("moveItem moves within its section", () => {
  expect(moveItem(twoSections(), "i-2", -1)).toEqual([move("i-2", "s-1", 0)]);
  expect(moveItem(twoSections(), "i-1", 1)).toEqual([move("i-1", "s-1", 1)]);
});

test("moveItem crosses into the neighbouring section at an edge, and stops at the ends", () => {
  expect(moveItem(twoSections(), "i-2", 1)).toEqual([move("i-2", "s-2", 0)]);
  expect(moveItem(twoSections(), "i-3", -1)).toEqual([move("i-3", "s-1", 2)]);
  expect(moveItem(twoSections(), "i-1", -1)).toEqual([]);
  expect(moveItem(twoSections(), "i-3", 1)).toEqual([]);
});

test("substitutions are added to and removed from the plan as it is now", () => {
  const plan = doc();
  plan.substitutions = [{ avoid: "Dips", use: "push_up", reason: "Shoulder" }];
  const added = applyOps(plan, addSubstitution(plan, { avoid: "Lunges", use: "leg_press", reason: "" }));
  expect(added.substitutions!.map((s) => s.avoid)).toEqual(["Dips", "Lunges"]);
  const removed = applyOps(added, removeSubstitution(added, { avoid: "Dips", use: "push_up" }));
  expect(removed.substitutions!.map((s) => s.avoid)).toEqual(["Lunges"]);
  expect(removeSubstitution(removed, { avoid: "Dips", use: "push_up" })).toEqual([]);
});

test("editTarget merges the edited fields into the target as it is now; a new kind replaces it", () => {
  const plan = doc();
  expect(editTarget(plan, "p1", { kind: "reps", fields: { min: 6 } })).toEqual([
    update("p1", { target: { kind: "reps", min: 6, max: 10 } }),
  ]);
  const time = { kind: "time" as const, min_s: 30, max_s: 45 };
  expect(editTarget(plan, "p1", { kind: "time", fields: time })).toEqual([update("p1", { target: time })]);
  expect(editTarget(plan, "gone", { kind: "reps", fields: { min: 6 } })).toEqual([]);
});

test("dropExercise keeps a drop inside the section as it is now, or adds to the workout", () => {
  const plan = doc();
  const [op] = dropExercise(plan, "w-1", "s-1", 99, "lat_pulldown", "new");
  expect(op).toMatchObject({ op: "insert", parent_id: "s-1", index: 2 });
  const gone = dropExercise(plan, "w-1", "s-gone", 0, "lat_pulldown", "new");
  expect(gone[0]).toMatchObject({ op: "insert", parent_id: "s-1", index: 2 });
});

// ---- Copying an item -------------------------------------------------------------------

function withSecondDay(): PlanDocument {
  const plan = doc();
  const bench = plan.workouts![0]!.sections![0]!.items![0]!;
  if (bench.type === "exercise") {
    bench.warmup = { enabled: true, sets: [{ percent: 40, reps: 10 }] };
    bench.cues = "Shoulders down";
  }
  plan.workouts!.push({
    id: "w-2",
    name: "Thursday",
    notes: "",
    weekday: 3,
    sections: [{ id: "s-9", name: null, items: [exerciseItem("i-9", "squat", [repsSet("p9", 90)])] }],
  });
  return plan;
}

/** Everything but the ids, to compare a copy with its original. */
function withoutIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutIds);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== "id").map(([k, v]) => [k, withoutIds(v)]),
    );
  return value;
}

test("copyItem puts a full copy of an exercise at the end of another workout, every id new", () => {
  const plan = withSecondDay();
  const after = applyOps(plan, copyItem(plan, "i-1", { workoutId: "w-2" }, "copy-1"));

  const items = after.workouts![1]!.sections![0]!.items!;
  expect(items.map((i) => i.id)).toEqual(["i-9", "copy-1"]);
  const original = plan.workouts![0]!.sections![0]!.items![0]!;
  const copy = items[1]!;
  // Sets, reps, weights, rest, warm-up, cues: all kept.
  expect(withoutIds(copy)).toEqual(withoutIds(original));
  if (copy.type !== "exercise" || original.type !== "exercise") throw new Error("not an exercise");
  const oldIds = new Set(original.sets.map((s) => s.id));
  expect(copy.sets.every((s) => !oldIds.has(s.id))).toBe(true);
  expect(new Set(copy.sets.map((s) => s.id)).size).toBe(copy.sets.length);
  // The original stays where it was.
  expect(after.workouts![0]!.sections![0]!.items!.map((i) => i.id)).toEqual(["i-1", "i-2"]);
});

test("copyItem copies a superset with new ids for its members", () => {
  const plan = withSecondDay();
  const section = plan.workouts![0]!.sections![0]!;
  section.items!.push({
    type: "group",
    id: "g-1",
    kind: "superset",
    rounds: 3,
    rest_after_round_s: 90,
    members: [
      { id: "m-1", exercise: "curl", target: { kind: "reps", min: 10, max: 12 }, weight_kg: "12.000", side: null, cues: "" },
      { id: "m-2", exercise: "pushdown", target: { kind: "reps", min: 10, max: 12 }, weight_kg: null, side: null, cues: "" },
    ],
  } as never);

  const after = applyOps(plan, copyItem(plan, "g-1", { workoutId: "w-2" }, "copy-g"));
  const copy = after.workouts![1]!.sections![0]!.items!.at(-1)!;

  expect(copy.id).toBe("copy-g");
  expect(withoutIds(copy)).toEqual(withoutIds(section.items!.at(-1)));
  if (copy.type !== "group") throw new Error("not a group");
  expect(copy.members.map((m) => m.id)).not.toContain("m-1");
  expect(copy.members.map((m) => m.id)).not.toContain("m-2");
});

test("copyItem with a section and position puts the copy there, also in the same workout", () => {
  const plan = withSecondDay();
  const after = applyOps(plan, copyItem(plan, "i-2", { workoutId: "w-1", sectionId: "s-1", index: 0 }, "c"));
  expect(after.workouts![0]!.sections![0]!.items!.map((i) => i.id)).toEqual(["c", "i-1", "i-2"]);
  // A position past the end is clamped, as for a dropped exercise.
  const end = applyOps(plan, copyItem(plan, "i-2", { workoutId: "w-1", sectionId: "s-1", index: 99 }, "c"));
  expect(end.workouts![0]!.sections![0]!.items!.map((i) => i.id)).toEqual(["i-1", "i-2", "c"]);
});

test("copyItem gives a workout with no sections an unnamed one", () => {
  const plan = withSecondDay();
  plan.workouts![1]!.sections = [];
  const after = applyOps(plan, copyItem(plan, "i-1", { workoutId: "w-2" }, "copy-1"));
  const sections = after.workouts![1]!.sections!;
  expect(sections).toHaveLength(1);
  expect(sections[0]!.items!.map((i) => i.id)).toEqual(["copy-1"]);
});

test("copyItem does nothing when the item or the workout is gone", () => {
  const plan = withSecondDay();
  expect(copyItem(plan, "nope", { workoutId: "w-2" }, "c")).toEqual([]);
  expect(copyItem(plan, "i-1", { workoutId: "nope" }, "c")).toEqual([]);
});

// ---- Supersets made and split ---------------------------------------------------------------

/** One section: bench press, leg curl, a superset of two, then a plank. */
function pairs(): PlanDocument {
  const plan = doc();
  plan.workouts![0]!.sections![0]!.items = [
    exerciseItem(
      "i-1",
      "bench_press",
      [
        repsSet("p1", 90, { weight_kg: "50.000", side: "each" }),
        repsSet("p2", 120, { weight_kg: "52.500", side: "each" }),
      ],
      { cues: "Shoulders back" },
    ),
    exerciseItem("i-2", "leg_curl", [repsSet("p3", 60, { weight_kg: "30.000" })], {
      cues: "Slow down",
    }),
    {
      type: "group",
      id: "g-1",
      kind: "superset",
      rounds: 3,
      rest_after_round_s: 75,
      members: [
        {
          id: "m-1",
          exercise: "face_pull",
          target: { kind: "reps", min: 12, max: 15 },
          weight_kg: "20.000",
          side: null,
          cues: "Elbows high",
        },
        {
          id: "m-2",
          exercise: "lateral_raise",
          target: { kind: "time", min_s: 30, max_s: 40 },
          weight_kg: null,
          side: "each",
          cues: "",
        },
      ],
    },
    exerciseItem("i-3", "plank", [repsSet("p4", 30)]),
  ];
  return plan;
}

const firstItems = (plan: PlanDocument) => plan.workouts![0]!.sections![0]!.items!;
const PAIR_IDS = { group: "g-new", members: ["m-a", "m-b"] as [string, string] };

test("a superset is made with the next exercise, sets, weight and rest from the first", () => {
  const after = firstItems(applyOps(pairs(), pairAsSuperset(pairs(), "i-1", PAIR_IDS)));
  expect(after.map((i) => i.id)).toEqual(["g-new", "g-1", "i-3"]);
  expect(after[0]).toMatchObject({
    type: "group",
    kind: "superset",
    rounds: 2,
    rest_after_round_s: 90,
    members: [
      { id: "m-a", exercise: "bench_press", weight_kg: "50.000", side: "each", cues: "Shoulders back" },
      { id: "m-b", exercise: "leg_curl", weight_kg: "30.000", side: null, cues: "Slow down" },
    ],
  });
});

test("the last exercise of a section pairs with the one before, in the plan's order", () => {
  const plan = doc();
  expect(supersetPartner(plan, "i-2")?.id).toBe("i-1");
  const after = firstItems(applyOps(plan, pairAsSuperset(plan, "i-2", PAIR_IDS)));
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({
    rounds: 2, // bench press is first in the plan
    members: [{ exercise: "bench_press" }, { exercise: "leg_curl" }],
  });
});

test("no superset beside a superset, alone in a section, or for one that is gone", () => {
  expect(supersetPartner(pairs(), "i-2")).toBeNull(); // the next one is a superset
  expect(supersetPartner(pairs(), "i-3")).toBeNull(); // the one before is
  expect(supersetPartner(pairs(), "g-1")).toBeNull();
  expect(pairAsSuperset(pairs(), "i-2", PAIR_IDS)).toEqual([]);
  expect(pairAsSuperset(pairs(), "gone", PAIR_IDS)).toEqual([]);
  const alone = doc();
  alone.workouts![0]!.sections![0]!.items!.pop();
  expect(supersetPartner(alone, "i-1")).toBeNull();
});

test("no superset when the sets of one of them are for different sides", () => {
  // A member has one side for all its rounds, so left and right sets would be lost.
  const plan = doc();
  firstItems(plan)[1] = exerciseItem("i-2", "leg_curl", [
    repsSet("p3", 60, { side: "left" }),
    repsSet("p4", 60, { side: "right" }),
  ]);
  expect(supersetPartner(plan, "i-1")).toBeNull();
  expect(supersetPartner(plan, "i-2")).toBeNull();
});

test("splitting a superset gives each member one set per round, in the same place", () => {
  const ops = splitGroup(pairs(), "g-1", ["n-1", "n-2"]);
  const after = firstItems(applyOps(pairs(), ops));
  expect(after.map((i) => i.id)).toEqual(["i-1", "i-2", "n-1", "n-2", "i-3"]);
  const [pull, raise] = [after[2]!, after[3]!];
  if (pull.type !== "exercise" || raise.type !== "exercise") throw new Error("expected exercises");
  expect(pull).toMatchObject({ exercise: "face_pull", cues: "Elbows high" });
  expect(pull.sets).toHaveLength(3);
  for (const set of pull.sets) {
    expect(set).toMatchObject({
      target: { kind: "reps", min: 12, max: 15 },
      weight_kg: "20.000",
      rest_s: 75,
      side: null,
    });
  }
  expect(raise.sets[0]).toMatchObject({ target: { kind: "time" }, side: "each", weight_kg: null });
  const setIds = [...pull.sets, ...raise.sets].map((s) => s.id);
  expect(new Set(setIds).size).toBe(6);
  // Asked again after a 409: the very same ids.
  expect(splitGroup(pairs(), "g-1", ["n-1", "n-2"])).toEqual(ops);
});

test("made and split again: the same exercises, order, weights, sides and cues", () => {
  const made = applyOps(pairs(), pairAsSuperset(pairs(), "i-1", PAIR_IDS));
  const split = firstItems(applyOps(made, splitGroup(made, "g-new", ["n-1", "n-2"])));
  expect(split.slice(0, 2)).toMatchObject([
    { exercise: "bench_press", cues: "Shoulders back", sets: [{ weight_kg: "50.000", side: "each" }, {}] },
    { exercise: "leg_curl", cues: "Slow down", sets: [{ weight_kg: "30.000", side: null }, {}] },
  ]);
});

test("splitting does nothing for a superset that is gone or changed its members", () => {
  expect(splitGroup(pairs(), "gone", ["n-1", "n-2"])).toEqual([]);
  expect(splitGroup(pairs(), "i-1", ["n-1", "n-2"])).toEqual([]);
  // Another device added a member meanwhile: it gets an id of its own, used nowhere else.
  const plan = pairs();
  const group = firstItems(plan)[2]!;
  if (group.type !== "group") throw new Error("expected a group");
  group.members.push({ ...group.members[0]!, id: "m-3", exercise: "dead_bug" });
  const after = firstItems(applyOps(plan, splitGroup(plan, "g-1", ["n-1", "n-2"])));
  expect(after.map((i) => i.type === "exercise" && i.exercise)).toEqual([
    "bench_press", "leg_curl", "face_pull", "lateral_raise", "dead_bug", "plank",
  ]);
  const ids = after.flatMap((i) => (i.type === "exercise" ? [i.id, ...i.sets.map((s) => s.id)] : []));
  expect(new Set(ids).size).toBe(ids.length);
});

test("withIds gives new things the same ids each time, and more when more are asked for", () => {
  const ids: string[] = [];
  const first = withIds(ids, () => [newId(), newId()]);
  expect(withIds(ids, () => [newId(), newId(), newId()]).slice(0, 2)).toEqual(first);
  expect(new Set(ids).size).toBe(3);
  expect(() =>
    withIds(ids, () => {
      throw new Error("unknown_id");
    }),
  ).toThrow();
  expect(ids).not.toContain(newId()); // outside of it: always a new one
});

test("moveItem takes a superset as one row and steps over it", () => {
  const up = firstItems(applyOps(pairs(), moveItem(pairs(), "i-3", -1)));
  expect(up.map((i) => i.id)).toEqual(["i-1", "i-2", "i-3", "g-1"]);
  const group = firstItems(applyOps(pairs(), moveItem(pairs(), "g-1", -1)));
  expect(group.map((i) => i.id)).toEqual(["i-1", "g-1", "i-2", "i-3"]);
});

test("a swap changes the exercise and leaves the weight of the old one behind", () => {
  const after = firstItems(applyOps(pairs(), swapExercise(pairs(), "i-1", "push_up")));
  expect(after[0]).toMatchObject({ exercise: "push_up", cues: "Shoulders back" });
  expect(after[0]!.type === "exercise" && after[0]!.sets.map((s) => s.weight_kg)).toEqual([null, null]);
  const member = firstItems(applyOps(pairs(), swapExercise(pairs(), "m-1", "cable_row")))[2]!;
  expect(member.type === "group" && member.members[0]).toMatchObject({
    exercise: "cable_row",
    weight_kg: null,
    target: { kind: "reps", min: 12, max: 15 },
  });
  expect(swapExercise(pairs(), "gone", "push_up")).toEqual([]);
});

test("moveItem passes over a section that cannot be seen: empty and without a name", () => {
  const plan = twoSections();
  const sections = plan.workouts![0]!.sections!;
  const hidden = (id: string) => ({ id, name: null, items: [] });
  sections.splice(1, 0, hidden("s-hidden"));
  sections.push(hidden("s-last"));
  expect(moveItem(plan, "i-2", 1)).toEqual([move("i-2", "s-2", 0)]);
  expect(moveItem(plan, "i-3", -1)).toEqual([move("i-3", "s-1", 2)]);
  expect(moveItem(plan, "i-3", 1)).toEqual([]);
  // One with a name is on the screen to move into.
  sections.at(-1)!.name = "Finisher";
  expect(moveItem(plan, "i-3", 1)).toEqual([move("i-3", "s-last", 0)]);
});

test("a superset has at most as many rounds as the server takes", () => {
  const plan = pairs();
  const lead = firstItems(plan)[0]!;
  if (lead.type !== "exercise") throw new Error("expected an exercise");
  lead.sets = Array.from({ length: 25 }, (_, i) => ({ ...lead.sets[0]!, id: `many-${i}` }));
  const [insert] = pairAsSuperset(plan, "i-1", PAIR_IDS);
  expect(insert).toMatchObject({ entity: { rounds: 20 } });
});
