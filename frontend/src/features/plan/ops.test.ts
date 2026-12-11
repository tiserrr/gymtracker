import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  addExercise,
  addExerciseToWorkout,
  addSubstitution,
  dropExercise,
  editTarget,
  moveItem,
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
