import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  addExercise,
  addSet,
  addWorkout,
  applyOps,
  move,
  type PlanDocument,
  removeEntity,
  toggleWarmup,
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
