// Swapping to any exercise, one side at a time or not, and adding one (adjust-today design §7, §8).
import {
  benchWorkout,
  exerciseItem,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import type { ListedExercise } from "./exerciseList";
import { planOps } from "./planOps";
import {
  createWorkout,
  currentStep,
  factsOf,
  liveSets,
  type PreparedWorkout,
  reduce,
  timeLeftS,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const BENCH = "i-bench";
const ROW = listedExercise("dumbbell_row", "Dumbbell row", { is_unilateral: true });
const PRESS = listedExercise("machine_press", "Machine press");
const PLANK = listedExercise("plank", "Plank", { measure: "time" });

const swap = (exercise: ListedExercise, eachSide: boolean, kg?: string, itemId = BENCH) =>
  ({ type: "SWAP", itemId, to: { exercise, eachSide, kg } }) as const;
const add = (exercise: ListedExercise, eachSide = false, kg?: string) =>
  ({
    type: "ADJUST_TODAY",
    adjustments: {
      off: [],
      swaps: {},
      added: [{ itemId: "new", choice: { exercise, eachSide, kg }, sets: 3 }],
    },
  }) satisfies WorkoutEvent;

function start(workout: PreparedWorkout, ...events: WorkoutEvent[]): WorkoutState {
  const created = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout });
  return send(reduce(created, { type: "START" }, T0), ...events);
}
let clock = T0;
beforeEach(() => {
  clock = T0;
});
function send(state: WorkoutState, ...events: WorkoutEvent[]): WorkoutState {
  return events.reduce((s, event) => reduce(s, event, (clock += 1_000)), state);
}
let ids = 0;
/** Logs the next `count` steps as prefilled, without the rests. */
function log(state: WorkoutState, count = 1): WorkoutState {
  for (let i = 0; i < count; i++) {
    state = send(state, { type: "SET_DONE", setId: `set-${++ids}` });
    if (state.phase === "rest") state = send(state, { type: "REST_SKIP" });
  }
  return state;
}
const logged = (state: WorkoutState) => liveSets(state).map((s) => [s.slug, s.setIndex, s.side]);
const setsOf = (state: WorkoutState, block = 0, member = 0) =>
  state.blocks[block]!.members[member]!.sets;

/** Right x4, then left x3, as separate sets. */
const uneven = () =>
  prepared(
    [
      exerciseItem("i-raise", "raise", [
        ...[1, 2, 3, 4].map((i) => repsSet(`r${i}`, 60, { side: "right" })),
        ...[1, 2, 3].map((i) => repsSet(`l${i}`, 60, { side: "left" })),
      ]),
    ],
    [preparedItem("i-raise", "raise", "Raise")],
  );

/** Bench with two warm-ups. */
const warm = () =>
  benchWorkout({
    warmups: [
      { kg: "20.000", reps: 10 },
      { kg: "40.000", reps: 6 },
    ],
  });

test("two-arm to one-arm: right then left, no rest between, one set and one block each", () => {
  let state = start(benchWorkout(), swap(ROW, true));
  expect(currentStep(state)).toMatchObject({ slug: "dumbbell_row", side: "right", number: 1, count: 3 });
  state = send(state, { type: "SET_DONE", setId: "right-1" });
  expect(state.phase).toBe("lift");
  expect(currentStep(state)).toMatchObject({ side: "left", number: 1 });
  state = send(state, { type: "SET_DONE", setId: "left-1" });
  expect(state.phase).toBe("rest");
  expect(state.restEndsAt! - state.restStartedAt!).toBe(90_000);
  expect(new Set(logged(state).map(([, index]) => index))).toEqual(new Set([0]));
});

test("logged sets stay with the old exercise; same number and rest for the others", () => {
  const state = log(log(start(benchWorkout())), 0);
  const swapped = send(state, swap(PRESS, false));
  expect(currentStep(swapped)).toMatchObject({ slug: "machine_press", number: 2, count: 3 });
  expect(setsOf(swapped).map((s) => s.restS)).toEqual([90, 90, 90]);
  expect(logged(log(swapped, 2))).toEqual([
    ["bench_press", 0, null],
    ["machine_press", 1, null],
    ["machine_press", 2, null],
  ]);
});

test("one side logged: that set counts as done and its other side is dropped", () => {
  const each = [1, 2, 3].map((i) => repsSet(`p${i}`, 60, { side: "each" }));
  const workout = prepared(
    [exerciseItem("i-a", "curl", each)],
    [preparedItem("i-a", "curl", "Curl")],
  );
  const swapped = send(log(start(workout)), swap(ROW, true, undefined, "i-a"));
  expect(currentStep(swapped)).toMatchObject({ slug: "dumbbell_row", number: 2, count: 3 });
  expect(logged(log(swapped, 4)).map(([slug, i, side]) => `${slug} ${i} ${side}`)).toEqual([
    "curl 0 right",
    "dumbbell_row 1 right",
    "dumbbell_row 1 left",
    "dumbbell_row 2 right",
    "dumbbell_row 2 left",
  ]);
});

test("swapping one member of a superset leaves the partner as it is", () => {
  const state = start(supersetWorkout());
  const swapped = send(state, swap(ROW, true, undefined, "m-a"));
  expect(swapped.blocks[0]!.members[1]).toBe(state.blocks[0]!.members[1]);
  expect(setsOf(swapped)).toHaveLength(3); // still one set a round
  expect(logged(log(swapped, 3))).toEqual([
    ["dumbbell_row", 0, "right"],
    ["dumbbell_row", 0, "left"],
    ["lateral_raise", 0, null],
  ]);
});

test("swapping back restores the sets, sides and figures not started", () => {
  const state = start(uneven());
  const bench = listedExercise("raise", "Raise");
  const there = send(state, swap(PLANK, false, undefined, "i-raise"));
  expect(setsOf(there)).toHaveLength(4);
  const back = send(there, swap(bench, false, undefined, "i-raise"));
  expect(back.blocks).toEqual(state.blocks);
  expect(back.plannedChanges).toEqual([]);

  // With a set of the other one logged: that one stays, the rest are the plan's again.
  const one = log(send(start(benchWorkout()), swap(ROW, true, "20.000")), 2);
  const again = send(one, swap(listedExercise("bench_press", "Bench press"), false));
  expect(currentStep(again)).toMatchObject({
    slug: "bench_press",
    number: 2,
    side: null,
    values: { kg: "52.500", reps: 8 },
  });
});

test("a second swap keeps the sets logged for the first", () => {
  const first = log(start(benchWorkout(), swap(ROW, true)), 2);
  const second = send(first, swap(PRESS, false));
  expect(logged(log(second, 2))).toEqual([
    ["dumbbell_row", 0, "right"],
    ["dumbbell_row", 0, "left"],
    ["machine_press", 1, null],
    ["machine_press", 2, null],
  ]);
  expect(second.plannedChanges).toEqual([
    { type: "swap", itemId: BENCH, from: "bench_press", to: "machine_press" },
  ]);
});

test("to seconds and on to reps: the plan's own reps again", () => {
  const time = start(benchWorkout(), swap(PLANK, false));
  expect(currentStep(time)!.target).toEqual({ kind: "time", min_s: 30, max_s: 45 });
  expect(currentStep(send(time, swap(PRESS, false)))!.target).toMatchObject({ min: 8, max: 10 });
});

test("the figures of a swapped exercise follow the set logged before, as for a planned one", () => {
  let state = start(benchWorkout(), swap(PRESS, false));
  expect(currentStep(state)!.values).toMatchObject({ kg: null, reps: 8 });
  state = send(state, { type: "ADJUST", field: "kg", value: "35.000" });
  state = log(state);
  expect(currentStep(state)!.values).toMatchObject({ kg: "35.000", reps: 8 });
});

test("a set logged heavier than the weight typed at the swap: the next one follows it", () => {
  let state = start(benchWorkout(), swap(PRESS, false, "30.000"));
  expect(currentStep(state)!.values.kg).toBe("30.000");
  state = log(send(state, { type: "ADJUST", field: "kg", value: "35.000" }));
  expect(currentStep(state)!.values.kg).toBe("35.000");
});

test("its own last time gives each set its figures and its 'last time' line", () => {
  const set = (set_index: number, kg: string, reps: number) => ({
    set_index, kg, reps, side: null, duration_s: null, distance_m: null, pain: null,
  });
  const known = listedExercise("machine_press", "Machine press", {
    step_kg: "5.000",
    done: {
      last: { date: "2026-12-01", sets: [set(0, "40.000", 9), set(1, "45.000", 8)] },
      marks: null as never,
      held: null,
    },
  });
  let state = start(benchWorkout(), swap(known, false));
  expect(currentStep(state)).toMatchObject({
    stepKg: "5.000",
    firstTime: false,
    last: { kg: "40.000", reps: 9 },
    values: { kg: "40.000", reps: 9 },
  });
  state = log(state);
  expect(currentStep(state)!.values).toMatchObject({ kg: "45.000", reps: 8 });
  expect(factsOf(state, "machine_press")).toMatchObject({ name: "Machine press", held: false });
});

test("an added exercise comes last: 3 sets, 8 to 12, rest 90, both sides when asked", () => {
  const state = start(benchWorkout(), add(ROW, true));
  const block = state.blocks.at(-1)!;
  expect(block).toMatchObject({ id: "new", sectionId: "s-main", group: null });
  expect(block.members[0]).toMatchObject({ slug: "dumbbell_row", name: "Dumbbell row", eachSide: true });
  expect(setsOf(state, 1).map((s) => [s.key, s.sides, s.restS, s.target])).toEqual(
    [0, 1, 2].map((i) => [
      `new:${i}`,
      ["right", "left"],
      90,
      { kind: "reps", min: 8, max: 12 },
    ]),
  );
  expect(currentStep(state)!.slug).toBe("bench_press");
  expect(currentStep(log(state, 3))).toMatchObject({ slug: "dumbbell_row", number: 1, side: "right" });
  // The same tap twice adds it once.
  expect(reduce(state, add(ROW, true), T0)).toBe(state);
});

test("nothing is added to a finished workout", () => {
  const finished = log(start(benchWorkout()), 3);
  expect(finished.status).toBe("finished");
  expect(send(finished, add(PRESS))).toBe(finished);
});

test("an added exercise can be swapped in turn: it is the new one, with nothing to go back to", () => {
  const state = start(benchWorkout(), add(ROW, true), swap(PRESS, false, undefined, "new"));
  expect(state.blocks[1]!.members[0]).toMatchObject({ slug: "machine_press", plannedSlug: "machine_press" });
  expect(setsOf(state, 1).map((s) => s.sides)).toEqual([[], [], []]);
  expect(state.plannedChanges).toEqual([]);
});

test.each([undefined, "30.000"])("swapped before the first set, weight %s: warm-ups lose theirs", (kg) => {
  const state = start(warm(), swap(ROW, true, kg));
  const [first, second] = setsOf(state);
  expect([first!.values.reps, second!.values.reps]).toEqual([10, 6]);
  for (const set of [first!, second!]) {
    expect(set).toMatchObject({ kind: "warmup", sides: [], planWeightKg: null, values: { kg: null } });
  }
  expect(currentStep(state)).toMatchObject({ kind: "warmup", typeWeight: true });
});

test("swapped for an exercise in time or distance: warm-ups not started are gone", () => {
  const state = send(log(start(warm())), swap(PLANK, false));
  expect(setsOf(state).map((s) => [s.kind, s.index])).toEqual([
    ["warmup", 0],
    ["working", 0],
    ["working", 1],
    ["working", 2],
  ]);
  expect(currentStep(state)).toMatchObject({ slug: "plank", kind: "working", values: { duration_s: 30 } });
});

test("right x4, left x3, three rights logged, swapped to two-arm, then one set more", () => {
  const swapped = send(log(start(uneven()), 3), swap(PRESS, false, undefined, "i-raise"));
  const more = send(swapped, { type: "ADD_SET", setKey: "more", blockId: "i-raise" });
  expect(setsOf(more).map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(setsOf(more).map((s) => s.sides.length)).toEqual([1, 1, 1, 0, 0, 0, 0]);
});

test("the same with an earlier right taken out again: still no index twice", () => {
  let state = log(start(uneven()), 3);
  const second = liveSets(state)[1]!;
  state = send(state, { type: "SET_REMOVE", setId: second.id }, swap(PRESS, false, undefined, "i-raise"));
  state = send(state, { type: "ADD_SET", setKey: "more", blockId: "i-raise" });
  const indexes = setsOf(state).map((s) => s.index);
  expect(indexes).toEqual(indexes.map((_, i) => i));
  // The one taken out is to do again, with the new exercise; the logged ones kept their numbers.
  expect(currentStep(state)).toMatchObject({ slug: "machine_press", number: 2, side: null });
});

test("one set more after the last was logged with the old one: it is the new exercise's", () => {
  const done = log(start(benchWorkout()), 2);
  const swapped = send(done, swap(ROW, true, "20.000"), { type: "REMOVE_SET", blockId: BENCH });
  const more = send(swapped, { type: "ADD_SET", setKey: "more", blockId: BENCH });
  expect(setsOf(more).at(-1)).toMatchObject({
    sides: ["right", "left"],
    planWeightKg: "20.000",
    values: { kg: "20.000" },
  });
});

test("time left counts each side of a swap, an added exercise, and one set more", () => {
  const target = { kind: "reps" as const, min: 8, max: 12 };
  const workout = prepared(
    [exerciseItem(BENCH, "bench_press", [1, 2, 3].map((i) => repsSet(`p${i}`, 90, { target })))],
    [preparedItem(BENCH, "bench_press", "Bench press")],
    { prediction: { total_s: 400, by_item: { [BENCH]: 400 }, by_section: {} } },
  );
  const planned = start(workout);
  expect(timeLeftS(planned)).toBe(400);
  // 3 sets of 8 to 12, 3 s a rep, rest 90, setup 60: 108 + 180 + 60
  expect(timeLeftS(send(planned, swap(PRESS, false)))).toBe(348);
  expect(timeLeftS(send(planned, swap(ROW, true)))).toBe(456);
  expect(timeLeftS(send(planned, add(PRESS)))).toBe(748);
  // One more: 36 s of work and 90 s of rest on the server's figure.
  expect(timeLeftS(send(planned, { type: "ADD_SET", setKey: "x" }))).toBe(526);
  // One set less: two thirds of it, as before.
  expect(timeLeftS(send(planned, { type: "REMOVE_SET" }))).toBe(267);
  // Its learned pace: (108 + 180) x 0.25 more.
  const slow = { ...PRESS, pace: 1.25 };
  expect(timeLeftS(send(planned, swap(slow, false)))).toBe(420);
});

test("time left of a superset with one half swapped to one side at a time", () => {
  // 3 rounds: (15 + 15 x 2) reps x 3 s x 3 = 405, two rests of 60, setup 60.
  expect(timeLeftS(start(supersetWorkout(), swap(ROW, true, undefined, "m-a")))).toBe(585);
});

test("a second tap on the same swap changes nothing more", () => {
  const once = log(start(benchWorkout(), swap(ROW, true)), 1);
  const twice = send(once, swap(ROW, true));
  expect(logged(twice)).toEqual(logged(once));
  expect(currentStep(twice)).toMatchObject({ number: 1, side: "left" });
});

// ---- A set's place once another exercise has come, and gone (one that was half done, taken out
// or put back)

const BACK = swap(listedExercise("bench_press", "Bench press"), false);
const idOf = (state: WorkoutState, place: number) => liveSets(state)[place]!.id;

test("one side logged, then back to the plan: that set is done, the next is the plan's", () => {
  const half = log(send(start(benchWorkout()), swap(ROW, true, "20.000")));
  expect(currentStep(send(half, BACK))).toMatchObject({
    slug: "bench_press",
    number: 2,
    side: null,
    values: { kg: "52.500", reps: 8 },
  });
});

test("a set logged before a swap and taken out is the new exercise's to do", () => {
  const one = log(start(benchWorkout()));
  const press = send(one, swap(PRESS, false));
  expect(currentStep(send(press, { type: "SET_REMOVE", setId: idOf(press, 0) }))).toMatchObject({
    slug: "machine_press",
    number: 1,
    values: { kg: null, reps: 8 },
  });
  const plank = send(one, swap(PLANK, false));
  expect(currentStep(send(plank, { type: "SET_REMOVE", setId: idOf(plank, 0) }))).toMatchObject({
    slug: "plank",
    number: 1,
    target: { kind: "time" },
    values: { kg: null, reps: null, duration_s: expect.any(Number) },
  });
});

test("figures typed for the old exercise do not come back with its set", () => {
  const heavier = send(start(benchWorkout()), { type: "ADJUST", field: "kg", value: "77.500" });
  const state = send(log(heavier), swap(PRESS, false));
  const out = send(state, { type: "SET_REMOVE", setId: idOf(state, 0) });
  expect(currentStep(out)).toMatchObject({ slug: "machine_press", number: 1, values: { kg: null } });
});

test("both sides taken out after going back to the plan: the plan's set again, and Undo", () => {
  const rows = log(send(start(benchWorkout()), swap(ROW, true, "20.000")), 2);
  const state = send(rows, BACK);
  const [right, left] = [idOf(state, 0), idOf(state, 1)];
  const half = send(state, { type: "SET_REMOVE", setId: left });
  expect(currentStep(half)).toMatchObject({ number: 2 }); // the other side is logged: done
  const none = send(half, { type: "SET_REMOVE", setId: right });
  expect(currentStep(none)).toMatchObject({ slug: "bench_press", number: 1, side: null });

  const undone = send(none, { type: "SET_RESTORE", setId: right }, { type: "SET_RESTORE", setId: left });
  expect(currentStep(undone)).toMatchObject({ slug: "bench_press", number: 2, side: null });
  expect(logged(undone)).toEqual(logged(state));
});

test("Undo of a taken-out set is refused once its place was done with the new exercise", () => {
  const rows = log(send(start(benchWorkout()), swap(ROW, true, "20.000")));
  const state = send(rows, BACK);
  const right = idOf(state, 0);
  const again = log(send(state, { type: "SET_REMOVE", setId: right }));
  expect(logged(again)).toEqual([["bench_press", 0, null]]);
  expect(send(again, { type: "SET_RESTORE", setId: right })).toBe(again);
});

test("a planned set done one side at a time, one side taken out: only that side is to do again", () => {
  const each = prepared(
    [exerciseItem("i-a", "curl", [1, 2].map((i) => repsSet(`p${i}`, 60, { side: "each" })))],
    [preparedItem("i-a", "curl", "Curl")],
  );
  const state = log(start(each), 2);
  const out = send(state, { type: "SET_REMOVE", setId: idOf(state, 1) });
  expect(currentStep(out)).toMatchObject({ number: 1, side: "left" });
});

test("a set taken away, then a swap, then Undo: it is the new exercise's", () => {
  const state = log(start(benchWorkout()));
  const last = setsOf(state).at(-1)!;
  const undone = send(
    state,
    { type: "REMOVE_SET", blockId: BENCH },
    swap(ROW, true, "20.000"),
    { type: "PUT_BACK_SET", blockId: BENCH, sets: [last] },
  );
  expect(setsOf(undone).at(-1)).toMatchObject({
    planSide: "each",
    planWeightKg: "20.000",
    values: { kg: "20.000" },
  });
});

test("one set more after going back to the plan is the plan's", () => {
  const rows = log(send(start(benchWorkout()), swap(ROW, true, "20.000")), 6);
  const state = send(rows, { type: "ADD_SET", setKey: "extra", blockId: BENCH }, BACK);
  expect(currentStep(state)).toMatchObject({ slug: "bench_press", number: 4, side: null });
  const more = send(state, { type: "ADD_SET", setKey: "extra-2", blockId: BENCH });
  expect(setsOf(more).at(-1)).toMatchObject({ planSide: null, planWeightKg: "50.000" });
  expect(currentStep(more)!.values.kg).not.toBe("20.000");
});

test("a set taken away while swapped leaves no gap in the numbers after going back", () => {
  const raise = swap(listedExercise("raise", "Raise"), false, undefined, "i-raise");
  const state = send(
    start(uneven()),
    swap(PRESS, false, undefined, "i-raise"),
    { type: "REMOVE_SET", blockId: "i-raise" },
    raise,
  );
  expect(setsOf(state).map((set) => set.index)).toEqual([0, 1, 2, 3, 4, 5]);
});

test("an uneven plan swapped twice, a set done between: the last set keeps both its sides", () => {
  const twice = send(
    log(send(start(uneven()), swap(PRESS, false, undefined, "i-raise"))),
    swap(ROW, true, "20.000", "i-raise"),
  );
  const last = setsOf(twice).at(-1)!;
  expect(last.sides).toHaveLength(2);
  const all = log(twice, 5); // to the first side of the last set
  const both = send(all, { type: "SET_DONE", setId: "last" });
  const out = send(both, { type: "SET_REMOVE", setId: idOf(all, 5) }, { type: "SET_REMOVE", setId: "last" });
  expect(setsOf(out).at(-1)!.sides).toHaveLength(2);
});

test("Adjust today leaves an exercise not reached before Finish as it was: its swap is offered", () => {
  const workout = prepared(
    ["a", "b", "c"].map((id) => exerciseItem(id, id, [repsSet(`${id}1`, 60)])),
    ["a", "b", "c"].map((id) => preparedItem(id, id, id)),
  );
  // One done, one swapped but not reached; a set added on Finish goes on with the workout.
  const over = send(log(start(workout)), swap(PRESS, false, undefined, "b"), { type: "FINISH" });
  const offered = planOps(over).ops;
  expect(offered).not.toEqual([]);
  const on = send(over, { type: "ADD_SET", setKey: "more" });
  const adjusted = send(on, {
    type: "ADJUST_TODAY",
    adjustments: { off: ["b"], swaps: {}, added: [] }, // c is on again
  });
  expect(adjusted.blocks.map((b) => b.members[0]!.skipped)).toEqual([null, "unlogged", null]);
  expect(planOps(adjusted).ops).toEqual(expect.arrayContaining(offered));
});

test("two swaps before a set is done are as one: the first leaves nothing behind", () => {
  const first = swap(PRESS, false, undefined, "i-raise");
  const second = swap(ROW, true, "20.000", "i-raise");
  const twice = send(start(uneven()), first, second);
  expect(setsOf(twice)).toEqual(setsOf(send(start(uneven()), second)));

  // Through an exercise in time, which has no warm-ups, they are there again.
  const press = swap(PRESS, false);
  const back = send(start(warm()), swap(PLANK, false), press);
  expect(setsOf(back)).toEqual(setsOf(send(start(warm()), press)));
});

describe("a warm-up of the planned exercise, taken out after a swap", () => {
  const warmups = (state: WorkoutState) => setsOf(state).filter((set) => set.kind === "warmup");

  test("is one of the new exercise: its weight is asked for", () => {
    const swapped = send(log(start(warm())), swap(PRESS, false));
    const setId = idOf(swapped, 0);
    const out = send(swapped, { type: "SET_REMOVE", setId });
    expect(currentStep(out)).toMatchObject({
      slug: "machine_press",
      kind: "warmup",
      number: 1,
      typeWeight: true,
      values: { kg: null },
    });
    const again = send(out, { type: "SET_RESTORE", setId });
    expect(currentStep(again)).toMatchObject({ kind: "warmup", number: 2 });
  });

  test("goes when the new one has none, and Undo puts it back in its place", () => {
    const swapped = send(log(start(warm())), swap(PLANK, false));
    const setId = idOf(swapped, 0);
    const out = send(swapped, { type: "SET_REMOVE", setId });
    expect(warmups(out)).toEqual([]);
    expect(currentStep(out)).toMatchObject({ slug: "plank", kind: "working" });
    const again = send(out, { type: "SET_RESTORE", setId });
    expect(warmups(again)).toHaveLength(1);
    expect(setsOf(again)[0]).toMatchObject({ kind: "warmup", index: 0 });
    expect(logged(again)).toEqual([["bench_press", 0, null]]);
  });
});
