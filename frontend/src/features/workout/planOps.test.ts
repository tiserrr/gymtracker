import { exerciseItem, prepared, preparedItem, repsSet, supersetWorkout, swapTo, listedExercise } from "../../test/workoutFixtures";
import { performedSnapshot, planOps } from "./planOps";
import { createWorkout, reduce, type WorkoutEvent, type WorkoutState } from "./workoutMachine";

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

test("a swap updates the exercise", () => {
  const state = workoutAfter([swapTo("i-curl", "hammer_curl")]);
  expect(planOps(state).ops).toEqual([
    { op: "update", id: "i-curl", fields: { exercise: "hammer_curl" } },
    { op: "update", id: "p3", fields: { weight_kg: null } }, // it was for the old lift
  ]);
});

test("a skipped exercise is never offered, nor its swap or set changes", () => {
  const skipped = workoutAfter([{ type: "SKIP_ITEM", itemId: "i-bench" }]);
  expect(planOps(skipped)).toEqual({ ops: [], changes: [] });

  const changedFirst = workoutAfter([
    { type: "ADD_SET", setKey: "new-set" },
    swapTo("i-bench", "push_up"),
    { type: "MOVE_ITEM", itemId: "i-bench", toIndex: 1 },
    { type: "SKIP_ITEM", itemId: "i-bench" },
  ]);
  expect(planOps(changedFirst)).toEqual({ ops: [], changes: [] });
});

test("leaving out a body part before Start offers nothing", () => {
  const adjustments = { off: ["i-bench", "i-raise"], swaps: {}, added: [] };
  expect(planOps(workoutAfter([{ type: "ADJUST_TODAY", adjustments }]))).toEqual({
    ops: [],
    changes: [],
  });
});

test("skipping does not disturb the order offered for moved exercises", () => {
  const moved: WorkoutEvent = { type: "MOVE_ITEM", itemId: "i-bench", toIndex: 2 };
  const plain = planOps(workoutAfter([moved]));
  expect(plain.changes).toEqual([{ type: "move", itemId: "i-bench" }]);
  for (const itemId of ["i-curl", "i-raise"]) {
    expect(planOps(workoutAfter([moved, { type: "SKIP_ITEM", itemId }]))).toEqual(plain);
  }
  // Only the skipped one was moved back: the other move stays.
  const both = workoutAfter([
    moved, // curl, raise, bench
    { type: "MOVE_ITEM", itemId: "i-curl", toIndex: 1 }, // raise, curl, bench
    { type: "SKIP_ITEM", itemId: "i-curl" },
  ]);
  expect(planOps(both).ops).toEqual(plain.ops);
  expect(planOps(both).changes).toEqual(plain.changes);
});

/** Four exercises of one set each, a to d, after these events. */
function fourAfter(events: WorkoutEvent[]) {
  const ids = ["a", "b", "c", "d"];
  const workout = prepared(
    ids.map((id) => exerciseItem(id, `lift_${id}`, [repsSet(`p-${id}`, 60)])),
    ids.map((id) => preparedItem(id, `lift_${id}`, `Lift ${id}`)),
  );
  return events.reduce<WorkoutState>(
    (state, event) => reduce(state, event, T0),
    createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout }),
  );
}

test("moves made around an exercise that is then skipped are read where they were made", () => {
  const move = (itemId: string, toIndex: number): WorkoutEvent => ({
    type: "MOVE_ITEM",
    itemId,
    toIndex,
  });
  // a, then b, put off: c b a d. Without a, c comes before b.
  const swapped = [move("a", 1), move("a", 2), move("b", 1)];
  const skipA: WorkoutEvent = { type: "SKIP_ITEM", itemId: "a" };
  const offer = planOps(fourAfter([...swapped, skipA]));
  expect(offer.ops).toEqual([{ op: "move", id: "c", parent_id: "s-main", index: 1 }]);
  expect(offer.changes).toEqual([{ type: "move", itemId: "b" }]);

  // c put off as well: b and c are in the plan's order again, so there is nothing to offer.
  expect(planOps(fourAfter([...swapped, move("c", 1), skipA]))).toEqual({ ops: [], changes: [] });
});

test("a move past an exercise that is then skipped is not offered", () => {
  const later = (itemId: string): WorkoutEvent => ({ type: "MOVE_ITEM", itemId, toIndex: 1 });
  const skipB: WorkoutEvent = { type: "SKIP_ITEM", itemId: "b" };
  const none = { ops: [], changes: [] };
  // a put off, then b: the plan's order again, and it stays that without b.
  expect(planOps(fourAfter([later("a"), later("b"), skipB]))).toEqual(none);
  // Only b was passed, and b is not done today.
  expect(planOps(fourAfter([later("a"), skipB]))).toEqual(none);
});

test("one half of a superset skipped: its swap is not offered, the partner's and the rounds are", () => {
  const events: WorkoutEvent[] = [
    swapTo("m-a", "band_pull_apart"),
    swapTo("m-b", "cable_raise"),
    { type: "ADD_SET", setKey: "r3" },
    { type: "SKIP_ITEM", itemId: "m-a" },
  ];
  const half = events.reduce<WorkoutState>(
    (state, event) => reduce(state, event, T0),
    createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: supersetWorkout(2) }),
  );
  expect(planOps(half).ops).toEqual([
    { op: "update", id: "m-b", fields: { exercise: "cable_raise", weight_kg: null } },
    { op: "update", id: "g-1", fields: { rounds: 3 } },
  ]);
  const whole = reduce(half, { type: "SKIP_ITEM", itemId: "m-b" }, T0);
  expect(planOps(whole)).toEqual({ ops: [], changes: [] });
  // It stays in the snapshot, so the superset keeps its two exercises.
  const item = performedSnapshot(whole).sections![0]!.items![0]!;
  expect(item.type === "group" && item.members).toHaveLength(2);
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
    swapTo("i-curl", "hammer_curl"),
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
      swapTo("i-curl", "hammer_curl"),
      { type: "ADD_SET", setKey: "new-set" },
    ],
    { deload_week: true },
  );
  expect(planOps(state).changes).toEqual([
    { type: "swap", itemId: "i-curl", from: "curl", to: "hammer_curl", sides: null },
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

// ---- Any exercise, one side at a time or not, and added ones (adjust-today design §7 to §9)

const ROW = listedExercise("dumbbell_row", "Dumbbell row", { is_unilateral: true });
const PRESS = listedExercise("machine_press", "Machine press");
const PLANK = listedExercise("plank", "Plank", { measure: "time" });
const swap = (itemId: string, exercise: typeof ROW, eachSide: boolean, kg?: string) =>
  ({ type: "SWAP", itemId, to: { exercise, eachSide, kg } }) as const;
const ADD: WorkoutEvent = {
  type: "ADJUST_TODAY",
  adjustments: {
    off: [],
    swaps: {},
    added: [{ itemId: "new", choice: { exercise: ROW, eachSide: true, kg: "20.000" }, sets: 3 }],
  },
};
const doneSet = (setId: string): WorkoutEvent => ({ type: "SET_DONE", setId });
const NO_REST: WorkoutEvent = { type: "REST_SKIP" };

/** Right x4, then left x3, as separate sets, after these events. */
function unevenAfter(events: WorkoutEvent[], extra = {}) {
  const sets = [
    ...[1, 2, 3, 4].map((i) => repsSet(`r${i}`, 60, { side: "right" })),
    ...[1, 2, 3].map((i) => repsSet(`l${i}`, 60, { side: "left" })),
  ];
  const workout = prepared(
    [exerciseItem("i-raise", "raise", sets)],
    [preparedItem("i-raise", "raise", "Raise")],
    extra,
  );
  const created = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout });
  let now = T0;
  return [{ type: "START" } as const, ...events].reduce<WorkoutState>(
    (state, event) => reduce(state, event, (now += 1_000)),
    created,
  );
}

test("a swap to one side updates the exercise, and side and weight of every plan set", () => {
  // Also of the set already logged with the bench press: it is the plan that changes.
  const state = workoutAfter([doneSet("a"), NO_REST, swap("i-bench", ROW, true, "20.000")]);
  const fields = { side: "each", weight_kg: "20.000" };
  expect(planOps(state)).toEqual({
    ops: [
      { op: "update", id: "i-bench", fields: { exercise: "dumbbell_row" } },
      { op: "update", id: "p1", fields },
      { op: "update", id: "p2", fields },
    ],
    changes: [
      { type: "swap", itemId: "i-bench", from: "bench_press", to: "dumbbell_row", sides: "each" },
    ],
  });
});

test("a swap to time also replaces the targets", () => {
  const target = { kind: "time", min_s: 30, max_s: 45 };
  expect(planOps(workoutAfter([swap("i-curl", PLANK, false)])).ops[1]).toEqual({
    op: "update",
    id: "p3",
    fields: { target, weight_kg: null },
  });
});

test.each([
  ["at once", []],
  ["after all four rights", ["a", "b", "c", "d"].flatMap((id) => [doneSet(id), NO_REST])],
])("right x4, left x3 to two-arm %s saves four sets, none listed as removed", (_, first) => {
  const { ops, changes } = planOps(unevenAfter([...first, swap("i-raise", PRESS, false)]));
  const fields = { side: null, weight_kg: null };
  expect(ops).toEqual([
    { op: "update", id: "i-raise", fields: { exercise: "machine_press" } },
    ...["r1", "r2", "r3", "r4"].map((id) => ({ op: "update", id, fields })),
    ...["l1", "l2", "l3"].map((id) => ({ op: "delete", id })),
  ]);
  expect(changes.map((c) => c.type)).toEqual(["swap"]);
});

test("a deload week does not offer a swap that changes sides or targets", () => {
  const lighter = { deload_week: true };
  for (const other of [swap("i-bench", ROW, true), swap("i-bench", PLANK, false)]) {
    expect(planOps(workoutAfter([other], lighter))).toEqual({ ops: [], changes: [] });
  }
  expect(planOps(workoutAfter([swap("i-bench", PRESS, false)], lighter)).changes).toHaveLength(1);
});

test("a set added to a swapped exercise is saved as that is done, also when logged before it", () => {
  const add: WorkoutEvent = { type: "ADD_SET", setKey: "more", blockId: "i-curl" };
  const both = [
    [add, swap("i-curl", ROW, true, "20.000")],
    [swap("i-curl", ROW, true, "20.000"), add],
  ].map((events) => planOps(workoutAfter(events)).ops.at(-1));
  for (const op of both) {
    expect(op).toMatchObject({
      op: "insert",
      parent_id: "i-curl",
      index: 1,
      entity: { id: "more", side: "each", weight_kg: "20.000" },
    });
  }
});

test("an added exercise is inserted at the end of the last section once a set is logged", () => {
  const none = { ops: [], changes: [] };
  expect(planOps(workoutAfter([ADD]))).toEqual(none);

  const only = ["i-bench", "i-curl", "i-raise"].map((itemId) => ({ type: "SKIP_ITEM", itemId }) as const);
  const logged = [ADD, ...only, doneSet("a")];
  const { ops, changes } = planOps(workoutAfter(logged));
  expect(ops).toEqual([
    {
      op: "insert",
      parent_id: "s-main",
      index: 3,
      entity: {
        type: "exercise",
        id: "new",
        exercise: "dumbbell_row",
        sets: [0, 1, 2].map((i) => ({
          id: `new:${i}`,
          rest_s: 90,
          side: "each",
          target: { kind: "reps", min: 8, max: 12 },
          weight_kg: "20.000",
        })),
      },
    },
  ]);
  expect(changes).toEqual([{ type: "add_exercise", itemId: "new", slug: "dumbbell_row" }]);
  expect(planOps(workoutAfter([...logged, { type: "SKIP_ITEM", itemId: "new" }]))).toEqual(none);
});

test("moves around an added exercise give the order the user had", () => {
  const choice = { exercise: listedExercise("dip", "Dip"), eachSide: false };
  const state = workoutAfter([
    {
      type: "ADJUST_TODAY",
      adjustments: { off: [], swaps: {}, added: [{ itemId: "new", choice, sets: 1 }] },
    },
    { type: "MOVE_ITEM", itemId: "new", toIndex: 0 },
    { type: "MOVE_ITEM", itemId: "i-raise", toIndex: 1 },
  ]);
  expect(state.blocks.map((b) => b.id)).toEqual(["new", "i-raise", "i-bench", "i-curl"]);
  expect(planOps(state).ops).toEqual([
    { op: "move", id: "i-raise", parent_id: expect.any(String), index: 0 },
  ]);
});

test("performedSnapshot: added in the last section, left-out ones stay, sides as done", () => {
  const state = workoutAfter([
    ADD,
    { type: "SKIP_ITEM", itemId: "i-curl" },
    swap("i-bench", ROW, true, "20.000"),
  ]);
  const items = performedSnapshot(state).sections![0]!.items!;
  expect(items.map((item) => item.id)).toEqual(["i-bench", "i-curl", "i-raise", "new"]);
  const [bench, , , added] = items;
  expect(bench).toMatchObject({
    exercise: "dumbbell_row",
    sets: [
      { id: "p1", side: "each", weight_kg: "20.000", rest_s: 90 },
      { id: "p2", side: "each", weight_kg: "20.000" },
    ],
  });
  expect(added).toMatchObject({ exercise: "dumbbell_row", sets: [{ id: "new:0", side: "each" }, {}, {}] });
});

test("what Adjust today swapped and added is offered as if done in the workout", () => {
  const choice = { exercise: listedExercise("dip", "Dip"), eachSide: false };
  const by = (events: WorkoutEvent[]) => planOps(workoutAfter(events)).ops;
  const one = by([
    { type: "SWAP", itemId: "i-raise", to: choice },
  ]);
  expect(one).not.toEqual([]);
  expect(
    by([{ type: "ADJUST_TODAY", adjustments: { off: [], swaps: { "i-raise": choice }, added: [] } }]),
  ).toEqual(one);
});

test.each([
  ["at once", []],
  ["with a set done between", [doneSet("a"), NO_REST]],
])("right x4, left x3 swapped twice %s: the plan keeps both sides, nothing was removed", (_, between) => {
  const second = swap("i-raise", ROW, true);
  const twice = unevenAfter([swap("i-raise", PRESS, false), ...between, second]);
  expect(planOps(twice)).toEqual(planOps(unevenAfter([second])));
});
