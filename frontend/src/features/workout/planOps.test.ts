import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { performedSnapshot, planOps } from "./planOps";
import { createWorkout, reduce, type WorkoutEvent } from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function workoutAfter(events: WorkoutEvent[], extra = {}) {
  const workout = prepared(
    [
      exerciseItem("i-bench", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("p3", 60)]),
      exerciseItem("i-raise", "lateral_raise", [repsSet("p4", 60)]),
    ],
    [
      preparedItem("i-bench", "bench_press", "Bench press"),
      preparedItem("i-curl", "curl", "Curl"),
      preparedItem("i-raise", "lateral_raise", "Lateral raise"),
    ],
    extra,
  );
  let state = reduce(
    createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout }),
    { type: "START" },
    T0,
  );
  for (const event of events) state = reduce(state, event, T0 + 1_000);
  return state;
}

test("no changes, no ops", () => {
  expect(planOps(workoutAfter([])).ops).toEqual([]);
});

test("a skipped exercise is deleted, a swap updates the exercise", () => {
  const state = workoutAfter([
    { type: "SKIP_ITEM" },
    { type: "SWAP", itemId: "i-curl", slug: "hammer_curl" },
  ]);
  expect(planOps(state).ops).toEqual([
    { op: "delete", id: "i-bench" },
    { op: "update", id: "i-curl", fields: { exercise: "hammer_curl" } },
  ]);
});

test("an added set is inserted at the end, a removed one deleted", () => {
  expect(planOps(workoutAfter([{ type: "ADD_SET", setKey: "new-set" }])).ops).toEqual([
    {
      op: "insert",
      parent_id: "i-bench",
      index: 2,
      entity: {
        id: "new-set",
        rest_s: 90,
        side: null,
        target: { kind: "reps", min: 8, max: 10 },
        weight_kg: "50.000",
      },
    },
  ]);
  expect(planOps(workoutAfter([{ type: "REMOVE_SET" }])).ops).toEqual([{ op: "delete", id: "p2" }]);
});

test("a moved exercise is moved within its section", () => {
  const state = workoutAfter([{ type: "MOVE_ITEM", itemId: "i-bench", toIndex: 2 }]);
  expect(planOps(state).ops).toEqual([
    { op: "move", id: "i-curl", parent_id: "s-main", index: 0 },
    { op: "move", id: "i-raise", parent_id: "s-main", index: 1 },
  ]);
});

test("set counts are not offered in a deload week (the plan has more sets than today)", () => {
  const state = workoutAfter([{ type: "ADD_SET", setKey: "new-set" }], { deload_week: true });
  expect(planOps(state).ops).toEqual([]);
});

test("the snapshot records swaps and added sets as performed", () => {
  const state = workoutAfter([
    { type: "SWAP", itemId: "i-curl", slug: "hammer_curl" },
    { type: "ADD_SET", setKey: "new-set" },
  ]);
  const snapshot = performedSnapshot(state);
  const [bench, curl] = snapshot.sections![0]!.items!;
  expect(curl).toMatchObject({ exercise: "hammer_curl" });
  expect(bench?.type === "exercise" && bench.sets.map((s) => s.id)).toEqual([
    "p1",
    "p2",
    "new-set",
  ]);
});

test("the offer lists exactly what the ops express: a deload week drops the added set", () => {
  const state = workoutAfter(
    [
      { type: "SWAP", itemId: "i-curl", slug: "hammer_curl" },
      { type: "ADD_SET", setKey: "new-set" },
    ],
    { deload_week: true },
  );
  expect(planOps(state).changes).toEqual([
    { type: "swap", itemId: "i-curl", from: "curl", to: "hammer_curl" },
  ]);
});

test("a move is listed once, for the exercise the user moved", () => {
  const state = workoutAfter([{ type: "MOVE_ITEM", itemId: "i-bench", toIndex: 2 }]);
  expect(planOps(state).changes).toEqual([{ type: "move", itemId: "i-bench" }]);
});

test("the snapshot keeps a group's rounds within what a plan allows (1 to 20)", () => {
  const member = (id: string, exercise: string) => ({
    id,
    exercise,
    cues: "",
    side: null,
    target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg: "20.000",
  });
  const workout = prepared(
    [
      {
        type: "group",
        id: "g-1",
        kind: "superset",
        rounds: 2,
        rest_after_round_s: 60,
        members: [member("m-a", "cable_row"), member("m-b", "pushdown")],
      },
    ],
    [
      preparedItem("m-a", "cable_row", "Cable row", { group_id: "g-1" }),
      preparedItem("m-b", "pushdown", "Pushdown", { group_id: "g-1" }),
    ],
  );
  const state = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout });
  const withRounds = (n: number) => ({
    ...state,
    blocks: state.blocks.map((b) => ({
      ...b,
      members: b.members.map((m) => ({
        ...m,
        sets: Array.from({ length: n }, (_, i) => ({ ...m.sets[0]!, key: `${m.itemId}:${i}` })),
      })),
    })),
  });
  const roundsIn = (n: number) => {
    const item = performedSnapshot(withRounds(n)).sections![0]!.items![0]!;
    return item.type === "group" ? item.rounds : null;
  };
  expect(roundsIn(0)).toBe(1);
  expect(roundsIn(25)).toBe(20);
});
