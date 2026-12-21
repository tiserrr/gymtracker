// Where a working set's starting figures come from (the "Prefill" order in workoutMachine.ts):
// today's suggestion, else last time's set at the same position, else the previous set of the
// same exercise and side logged in this workout, else the plan. Invented data throughout.
import {
  benchWorkout,
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  substitute,
} from "../../test/workoutFixtures";
import {
  createWorkout,
  currentStep,
  reduce,
  settleLoaded,
  type SetValues,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

let clock = T0;
let ids = 0;

function start(workout = squatWorkout()): WorkoutState {
  clock = T0;
  const state = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout });
  return reduce(state, { type: "START" }, T0);
}

function send(state: WorkoutState, event: WorkoutEvent): WorkoutState {
  clock += 1_000;
  return reduce(state, event, clock);
}

/** Log the step now shown, with the given figures adjusted first, and skip the rest after it. */
function log(state: WorkoutState, figures: Partial<SetValues> = {}): WorkoutState {
  for (const [field, value] of Object.entries(figures)) {
    state = send(state, { type: "ADJUST", field, value } as WorkoutEvent);
  }
  ids += 1;
  state = send(state, { type: "SET_DONE", setId: `set-${ids}` });
  return state.phase === "rest" ? send(state, { type: "REST_SKIP" }) : state;
}

/** The figures a planned set holds now, by member and position in the member's sets. */
function figures(state: WorkoutState, setIndex: number, memberIndex = 0, itemIndex = 0) {
  return state.blocks[itemIndex]!.members[memberIndex]!.sets[setIndex]!.values;
}

const kgReps = (kg: string | null, reps: number | null) => ({
  kg,
  reps,
  duration_s: null,
  distance_m: null,
});

/** Squat: 3 sets of 8-10 at 50 kg, no last time and no suggestion. */
function squatWorkout(extra: Parameters<typeof preparedItem>[3] = {}) {
  return prepared(
    [exerciseItem("i-squat", "squat", [repsSet("p1", 90), repsSet("p2", 90), repsSet("p3", 90)])],
    [preparedItem("i-squat", "squat", "Squat", extra)],
  );
}

function lastTime(entries: [number, string, number][]) {
  return {
    date: "2026-12-07",
    sets: entries.map(([set_index, kg, reps]) => ({
      set_index,
      kg,
      reps,
      side: null,
      duration_s: null,
      distance_m: null,
      pain: null,
    })),
  };
}

test("the first set with nothing before it starts from the plan", () => {
  const state = start();
  expect(currentStep(state)?.values).toEqual(kgReps("50.000", 8));
});

test("the next set starts from the set logged before it", () => {
  let state = log(start(), { kg: "60.000", reps: 10 });

  expect(currentStep(state)?.values).toEqual(kgReps("60.000", 10));
  // Set 3 with only set 1 logged takes set 1's figures too.
  expect(figures(state, 2)).toEqual(kgReps("60.000", 10));

  state = log(state, { reps: 7 });
  expect(figures(state, 2)).toEqual(kgReps("60.000", 7));
});

test("with no history the next set follows the set before, not the server's plan echo", () => {
  // With no last time the server still sends a suggestion: the plan's figures, reason
  // "no_history". That is the plan (Prefill 4), not today's suggestion (Prefill 1).
  const noWeight = (id: string) => repsSet(id, 90, { weight_kg: null });
  const workout = prepared(
    [exerciseItem("i-squat", "squat", [noWeight("p1"), noWeight("p2"), noWeight("p3")])],
    [
      preparedItem("i-squat", "squat", "Squat", {
        suggestion: {
          reason: "no_history",
          sets: [0, 1, 2].map(() => ({ kg: null, reps: 8 })),
        },
      }),
    ],
  );
  let state = start(workout);
  expect(currentStep(state)?.values).toEqual(kgReps(null, 8));

  state = log(state, { kg: "60.000", reps: 8 });
  expect(currentStep(state)?.values).toEqual(kgReps("60.000", 8));
  expect(figures(state, 2)).toEqual(kgReps("60.000", 8));
});

test("today's suggestion wins over the set logged before", () => {
  const workout = benchWorkout({ last: null });
  const state = log(start(workout), { kg: "60.000", reps: 6 });

  expect(currentStep(state)?.values).toEqual(kgReps("52.500", 8));
});

test("last time's set at the same position wins over the set logged before", () => {
  const workout = squatWorkout({
    last: lastTime([
      [0, "50.000", 10],
      [2, "47.500", 9],
    ]),
  });
  const state = log(start(workout), { kg: "55.000", reps: 9 });

  // Set 2 had no set last time: it follows set 1. Set 3 had one: it keeps it.
  expect(figures(state, 1)).toEqual(kgReps("55.000", 9));
  expect(figures(state, 2)).toEqual(kgReps("47.500", 9));
});

test("fixing a logged set moves the sets after it, unless the user changed them", () => {
  let state = log(start());
  const first = state.lastSetId!;
  expect(currentStep(state)?.values).toEqual(kgReps("50.000", 8));

  state = send(state, { type: "SET_EDIT", setId: first, values: { kg: "57.500", reps: 7 } });
  expect(currentStep(state)?.values).toEqual(kgReps("57.500", 7));
  expect(figures(state, 2)).toEqual(kgReps("57.500", 7));

  // The user sets set 2's weight: a later fix of set 1 leaves set 2 alone, set 3 still follows.
  state = send(state, { type: "ADJUST", field: "kg", value: "52.500" });
  state = send(state, { type: "SET_EDIT", setId: first, values: { kg: "60.000", reps: 6 } });
  expect(currentStep(state)?.values).toEqual(kgReps("52.500", 7));
  expect(figures(state, 2)).toEqual(kgReps("60.000", 6));
});

test("an each-side set carries from the side done first", () => {
  const each = (id: string) => repsSet(id, 60, { side: "each", weight_kg: "20.000" });
  const workout = prepared(
    [exerciseItem("i-row", "one_arm_row", [each("p1"), each("p2")])],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );
  let state = log(start(workout), { kg: "30.000", reps: 10 }); // right
  expect(currentStep(state)).toMatchObject({ side: "left", values: kgReps("30.000", 10) });
  const left = log(state);
  state = send(left, { type: "SET_EDIT", setId: left.lastSetId!, values: { kg: "25.000" } });

  expect(currentStep(state)).toMatchObject({ side: "right", values: kgReps("30.000", 10) });
});

test("a one-side set carries from the last set of the same side", () => {
  const side = (id: string, s: "left" | "right") =>
    repsSet(id, 60, { side: s, weight_kg: "20.000" });
  const workout = prepared(
    [
      exerciseItem("i-lunge", "lunge", [
        side("p1", "right"),
        side("p2", "left"),
        side("p3", "right"),
        side("p4", "left"),
      ]),
    ],
    [preparedItem("i-lunge", "lunge", "Lunge")],
  );
  let state = log(start(workout), { kg: "24.000", reps: 10 });
  // No left set logged yet: the left set starts from the plan.
  expect(currentStep(state)).toMatchObject({ side: "left", values: kgReps("20.000", 8) });

  state = log(state, { kg: "22.000", reps: 9 });
  expect(figures(state, 2)).toEqual(kgReps("24.000", 10));
  expect(figures(state, 3)).toEqual(kgReps("22.000", 9));
});

test("warm-ups keep their own figures and never seed the working sets", () => {
  const workout = squatWorkout({
    warmups: [
      { kg: "20.000", reps: 10 },
      { kg: "40.000", reps: 6 },
    ],
  });
  let state = log(start(workout), { kg: "25.000", reps: 12 });
  expect(currentStep(state)).toMatchObject({ kind: "warmup", values: kgReps("40.000", 6) });

  state = log(state, { kg: "45.000" });
  expect(currentStep(state)).toMatchObject({ kind: "working", values: kgReps("50.000", 8) });
});

test("a superset carries each member from its own previous round", () => {
  const member = (id: string, exercise: string, weight_kg: string) => ({
    id,
    exercise,
    cues: "",
    side: null,
    target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg,
  });
  const workout = prepared(
    [
      {
        type: "group",
        id: "g-1",
        kind: "superset",
        rounds: 2,
        rest_after_round_s: 60,
        members: [member("m-a", "cable_row", "20.000"), member("m-b", "pushdown", "15.000")],
      },
    ],
    [
      preparedItem("m-a", "cable_row", "Cable row", { group_id: "g-1" }),
      preparedItem("m-b", "pushdown", "Pushdown", { group_id: "g-1" }),
    ],
  );
  let state = log(start(workout), { kg: "25.000", reps: 14 });
  // B1 does not take A1's figures.
  expect(currentStep(state)).toMatchObject({ slug: "pushdown", values: kgReps("15.000", 12) });

  state = log(state, { kg: "17.500" });
  expect(currentStep(state)).toMatchObject({ slug: "cable_row", values: kgReps("25.000", 14) });
  expect(figures(state, 1, 1)).toEqual(kgReps("17.500", 12));
});

test("timed and distance sets carry their seconds and metres", () => {
  const workout = prepared(
    [
      exerciseItem("i-plank", "plank", [
        repsSet("t1", 60, { target: { kind: "time", min_s: 30, max_s: 45 }, weight_kg: null }),
        repsSet("t2", 60, { target: { kind: "time", min_s: 30, max_s: 45 }, weight_kg: null }),
      ]),
      exerciseItem("i-row", "rowing", [
        repsSet("d1", 60, { target: { kind: "distance", meters: 500 }, weight_kg: null }),
        repsSet("d2", 60, { target: { kind: "distance", meters: 500 }, weight_kg: null }),
      ]),
    ],
    [preparedItem("i-plank", "plank", "Plank"), preparedItem("i-row", "rowing", "Rowing")],
  );
  let state = log(start(workout), { duration_s: 40 });
  expect(currentStep(state)?.values).toEqual({
    kg: null,
    reps: null,
    duration_s: 40,
    distance_m: null,
  });

  state = log(log(state), { distance_m: 600 });
  expect(currentStep(state)?.values).toEqual({
    kg: null,
    reps: null,
    duration_s: null,
    distance_m: 600,
  });
});

test("sets logged before a swap do not seed the substitute", () => {
  const workout = squatWorkout({ substitutes: [substitute("leg_press", "Leg press")] });
  let state = log(start(workout), { kg: "60.000", reps: 10 });
  state = send(state, { type: "SWAP", itemId: "i-squat", slug: "leg_press" });
  expect(currentStep(state)?.values).toEqual(kgReps(null, 8));

  state = log(state, { kg: "120.000", reps: 12 });
  expect(currentStep(state)?.values).toEqual(kgReps("120.000", 12));

  // Back to squats: the squat set logged before the swaps is the one before set 3.
  state = send(state, { type: "SWAP", itemId: "i-squat", slug: "squat" });
  expect(currentStep(state)?.values).toEqual(kgReps("60.000", 10));
});

test("removing the set before puts the next set back to the plan", () => {
  let state = log(start(), { kg: "60.000" });
  expect(currentStep(state)?.values).toEqual(kgReps("60.000", 8));

  state = send(state, { type: "SET_REMOVE", setId: state.lastSetId! });
  expect(figures(state, 1)).toEqual(kgReps("50.000", 8));
  // Set 1 is the next set again; the user had set its weight, so it keeps it.
  expect(currentStep(state)).toMatchObject({ number: 1, values: kgReps("60.000", 8) });

  state = send(state, { type: "SET_RESTORE", setId: `set-${ids}` });
  expect(currentStep(state)).toMatchObject({ number: 2, values: kgReps("60.000", 8) });
});

test("an added set takes the set logged before it", () => {
  let state = log(log(log(start())));
  expect(state.status).toBe("finished");
  state = send(state, { type: "SET_EDIT", setId: state.lastSetId!, values: { kg: "65.000" } });

  state = send(state, { type: "ADD_SET", setKey: "added-1" });
  expect(currentStep(state)).toMatchObject({ number: 4, values: kgReps("65.000", 8) });
});

test("an added set with nothing logged before it keeps what it copied", () => {
  const state = send(start(), { type: "ADD_SET", setKey: "added-1" });
  expect(figures(state, 3)).toEqual(kgReps("50.000", 8));
});

test("a step that changes nothing returns the same state", () => {
  const state = log(start());
  expect(send(state, { type: "REST_ADD_30" })).toBe(state);
});

test("a set logged again out of order does not hide a later position", () => {
  let state = log(start(), { kg: "55.000" });
  const first = state.lastSetId!;
  state = log(state, { kg: "60.000" });
  state = send(state, { type: "SET_REMOVE", setId: first });
  state = log(state, { kg: "52.500" }); // set 1 again, logged after set 2

  // Set 3 takes set 2, the highest position before it, not the newest set.
  expect(currentStep(state)).toMatchObject({ number: 3, values: kgReps("60.000", 8) });
});

test("a set counted in reps after a timed set keeps its reps from the plan", () => {
  const workout = prepared(
    [
      exerciseItem("i-carry", "farmer_carry", [
        repsSet("t1", 60, { target: { kind: "time", min_s: 30, max_s: 45 }, weight_kg: "24.000" }),
        repsSet("r1", 60, { weight_kg: "24.000" }),
      ]),
    ],
    [preparedItem("i-carry", "farmer_carry", "Farmer carry")],
  );
  const state = log(start(workout), { kg: "28.000", duration_s: 40 });

  expect(currentStep(state)?.values).toEqual(kgReps("28.000", 8));
});

test("skipping, bringing back and moving exercises keep each exercise's own carry", () => {
  const workout = prepared(
    [
      exerciseItem("i-squat", "squat", [repsSet("p1", 90), repsSet("p2", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("c1", 60, { weight_kg: "12.000" })]),
      exerciseItem("i-calf", "calf_raise", [repsSet("k1", 60, { weight_kg: "40.000" })]),
    ],
    [
      preparedItem("i-squat", "squat", "Squat"),
      preparedItem("i-curl", "curl", "Curl"),
      preparedItem("i-calf", "calf_raise", "Calf raise"),
    ],
  );
  let state = log(start(workout), { kg: "60.000", reps: 10 });
  state = send(state, { type: "SKIP_ITEM", itemId: "i-squat" });
  expect(currentStep(state)).toMatchObject({ slug: "curl", values: kgReps("12.000", 8) });

  state = send(state, { type: "MOVE_ITEM", itemId: "i-calf", toIndex: 0 });
  state = send(state, { type: "UNSKIP_ITEM", itemId: "i-squat" });
  expect(currentStep(state)).toMatchObject({ slug: "calf_raise", values: kgReps("40.000", 8) });
  expect(figures(state, 1, 0, 1)).toEqual(kgReps("60.000", 10));
});

test("a workout read back from this device has its sets to do carried", () => {
  const state = log(start(), { kg: "60.000", reps: 10 });
  // As a copy saved before its sets to do were carried would hold them: at the plan.
  const sets = state.blocks[0]!.members[0]!.sets.map((s, i) =>
    i === 0 ? s : { ...s, values: kgReps("50.000", 8) },
  );
  const block = state.blocks[0]!;
  const saved = { ...state, blocks: [{ ...block, members: [{ ...block.members[0]!, sets }] }] };

  expect(currentStep(settleLoaded(saved))?.values).toEqual(kgReps("60.000", 10));
});
