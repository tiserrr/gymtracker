import {
  benchWorkout,
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import {
  changedSets,
  createWorkout,
  currentStep,
  isOut,
  MAX_GROUP_ROUNDS,
  reduce,
  timeLeftS,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function start(preparedWorkout = benchWorkout()): WorkoutState {
  const state = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: preparedWorkout });
  return reduce(state, { type: "START" }, T0);
}

let ids = 0;
function done(state: WorkoutState, now: number): WorkoutState {
  ids += 1;
  return reduce(state, { type: "SET_DONE", setId: `set-${ids}` }, now);
}

/** Logs every remaining set, skipping each rest, and returns the logged sets in order. */
function logAll(state: WorkoutState, from = T0) {
  let now = from;
  while (state.phase !== "done") {
    now += 30_000;
    state = done(state, now);
    if (state.phase === "rest") state = reduce(state, { type: "REST_SKIP" }, now + 1_000);
  }
  const sets = Object.values(state.sets).sort((a, b) => a.completedAt - b.completedAt);
  return { state, sets };
}

test("set_done starts rest with planned seconds", () => {
  const state = done(start(), T0 + 40_000);

  expect(state.phase).toBe("rest");
  expect(state.restEndsAt).toBe(T0 + 40_000 + 90_000);
  const [logged] = Object.values(state.sets);
  expect(logged).toMatchObject({
    kind: "working",
    setIndex: 0,
    kg: "52.500",
    reps: 8,
    startedAt: T0,
    completedAt: T0 + 40_000,
  });
});

test("+30 sec extends restEndsAt by 30000", () => {
  const resting = done(start(), T0 + 40_000);
  const extended = reduce(resting, { type: "REST_ADD_30" }, T0 + 50_000);

  expect(extended.restEndsAt).toBe(resting.restEndsAt! + 30_000);
});

test("skip records actual rest_taken_s", () => {
  const resting = done(start(), T0);
  const lifting = reduce(resting, { type: "REST_SKIP" }, T0 + 47_000);

  expect(lifting.phase).toBe("lift");
  expect(lifting.sets[resting.lastSetId!]!.restTakenS).toBe(47);
  // The next set starts when the rest ends.
  expect(done(lifting, T0 + 80_000).sets[`set-${ids}`]!.startedAt).toBe(T0 + 47_000);
});

test("rest elapsing on its own records the rest too", () => {
  const resting = done(start(), T0);
  const lifting = reduce(resting, { type: "REST_ELAPSED" }, T0 + 91_000);

  expect(lifting.phase).toBe("lift");
  expect(lifting.sets[resting.lastSetId!]!.restTakenS).toBe(91);
});

test("warm-up comes before working sets", () => {
  const state = start(
    benchWorkout({
      warmups: [
        { kg: "20.000", reps: 10 },
        { kg: "40.000", reps: 6 },
      ],
    }),
  );
  expect(currentStep(state)).toMatchObject({ kind: "warmup", values: { kg: "20.000", reps: 10 } });

  const { sets } = logAll(state);
  expect(sets.map((s) => [s.kind, s.setIndex, s.kg])).toEqual([
    ["warmup", 0, "20.000"],
    ["warmup", 1, "40.000"],
    ["working", 0, "52.500"],
    ["working", 1, "52.500"],
    ["working", 2, "52.500"],
  ]);
});

test("each-side alternates starting right", () => {
  const each = (id: string) => repsSet(id, 45, { side: "each" });
  const workout = prepared(
    [
      exerciseItem("i-row", "one_arm_row", [
        each("p1"),
        each("p2"),
        each("p3"),
        repsSet("p4", 45, { side: "right" }),
      ]),
    ],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );

  const { sets } = logAll(start(workout));
  expect(sets.map((s) => s.side)).toEqual([
    "right",
    "left",
    "right",
    "left",
    "right",
    "left",
    "right",
  ]);
  // Both halves of a set share its position.
  expect(sets.map((s) => s.setIndex)).toEqual([0, 0, 1, 1, 2, 2, 3]);
});

test("the second side follows without a rest; rest comes after the set", () => {
  const workout = prepared(
    [
      exerciseItem(
        "i-row",
        "one_arm_row",
        [repsSet("p1", 45, { side: "each" }), repsSet("p2", 45, { side: "each" })],
        { start_side: "left" },
      ),
    ],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );
  let state = done(start(workout), T0 + 10_000);
  expect(state.phase).toBe("lift");
  expect(currentStep(state)?.side).toBe("right");
  state = done(state, T0 + 20_000);
  expect(state.phase).toBe("rest");
});

test("swap keeps logged sets and changes slug for remaining", () => {
  const workout = benchWorkout({
    substitutes: [
      {
        ...preparedItem("x", "dumbbell_bench_press", "Dumbbell bench press").exercise!,
        reason: null, held: null,
      },
    ],
  });
  let state = done(start(workout), T0 + 30_000);
  state = reduce(state, { type: "REST_SKIP" }, T0 + 60_000);
  state = reduce(
    state,
    { type: "SWAP", itemId: "i-bench", slug: "dumbbell_bench_press" },
    T0 + 61_000,
  );

  expect(currentStep(state)).toMatchObject({
    slug: "dumbbell_bench_press",
    name: "Dumbbell bench press",
  });
  const { sets } = logAll(state, T0 + 61_000);
  expect(sets.map((s) => s.slug)).toEqual([
    "bench_press",
    "dumbbell_bench_press",
    "dumbbell_bench_press",
  ]);
  expect(state.plannedChanges).toEqual([
    { type: "swap", itemId: "i-bench", from: "bench_press", to: "dumbbell_bench_press" },
  ]);
});

test("swap to a bodyweight substitute clears the weight of the sets still to do", () => {
  const pushups = { ...preparedItem("x", "pushups", "Push-ups").exercise!, reason: null, held: null };
  const workout = benchWorkout({ substitutes: [{ ...pushups, measure: "reps" }] });
  let state = done(start(workout), T0 + 30_000);
  state = reduce(state, { type: "REST_SKIP" }, T0 + 60_000);
  state = reduce(state, { type: "SWAP", itemId: "i-bench", slug: "pushups" }, T0 + 61_000);

  // Bench was 52.5 kg x 8; push-ups have no weight and start from the range minimum.
  expect(currentStep(state)).toMatchObject({
    slug: "pushups",
    measure: "reps",
    values: { kg: null, reps: 8 },
  });
  const { sets } = logAll(state, T0 + 61_000);
  expect(sets.map((s) => [s.slug, s.kg])).toEqual([
    ["bench_press", "52.500"],
    ["pushups", null],
    ["pushups", null],
  ]);
});

test("swap to a weighted substitute asks for a new weight, and swapping back restores it", () => {
  const dumbbells = {
    ...preparedItem("x", "dumbbell_bench_press", "Dumbbell bench press").exercise!,
    reason: null, held: null,
  };
  const workout = benchWorkout({ substitutes: [dumbbells] });
  let state = reduce(
    start(workout),
    { type: "SWAP", itemId: "i-bench", slug: "dumbbell_bench_press" },
    T0 + 1_000,
  );
  expect(currentStep(state)?.values).toMatchObject({ kg: null, reps: 8 });

  state = reduce(state, { type: "SWAP", itemId: "i-bench", slug: "bench_press" }, T0 + 2_000);
  expect(currentStep(state)?.values).toMatchObject({ kg: "52.500", reps: 8 });
});

test("finish with unlogged items marks them skipped", () => {
  const workout = prepared(
    [
      exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("p2", 60)]),
    ],
    [preparedItem("i-bench", "bench_press", "Bench press"), preparedItem("i-curl", "curl", "Curl")],
  );
  let state = done(start(workout), T0 + 30_000);
  state = reduce(state, { type: "FINISH" }, T0 + 60_000);

  expect(state.status).toBe("finished");
  expect(state.phase).toBe("done");
  expect(state.endedAt).toBe(T0 + 60_000);
  expect(state.blocks.map((b) => [b.id, b.members[0]!.skipped])).toEqual([
    ["i-bench", null],
    ["i-curl", "unlogged"],
  ]);
  // Not doing an exercise is not a wish to change the plan.
  expect(state.plannedChanges).toEqual([]);
});

test("the last set logged finishes the workout, without a rest", () => {
  const workout = prepared(
    [exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)])],
    [preparedItem("i-bench", "bench_press", "Bench press")],
  );
  const state = done(start(workout), T0 + 30_000);

  expect(state.phase).toBe("done");
  expect(state.restEndsAt).toBeUndefined();
  expect(state.status).toBe("finished"); // one tap fewer: no Finish to press
  expect(state.endedAt).toBe(T0 + 30_000);
});

test("a superset walks member A, member B, then rests after the round", () => {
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

  let state = done(start(workout), T0 + 30_000);
  expect(state.phase).toBe("lift");
  expect(currentStep(state)).toMatchObject({ slug: "pushdown", cursor: { setIndex: 0 } });
  state = done(state, T0 + 60_000);
  expect(state.phase).toBe("rest");
  expect(state.restEndsAt).toBe(T0 + 60_000 + 60_000);
  state = reduce(state, { type: "REST_ELAPSED" }, T0 + 120_000);
  expect(currentStep(state)).toMatchObject({ slug: "cable_row", cursor: { setIndex: 1 } });

  const { sets } = logAll(state, T0 + 120_000);
  expect(sets.map((s) => [s.itemId, s.setIndex])).toEqual([
    ["m-a", 0],
    ["m-b", 0],
    ["m-a", 1],
    ["m-b", 1],
  ]);
});

test("adjusting changes the set about to be logged", () => {
  let state = start();
  state = reduce(state, { type: "ADJUST", field: "kg", value: "55.000" }, T0 + 1_000);
  state = reduce(state, { type: "ADJUST", field: "reps", value: 7 }, T0 + 2_000);
  state = done(state, T0 + 30_000);

  expect(state.sets[state.lastSetId!]).toMatchObject({ kg: "55.000", reps: 7 });
});

test("skipping an exercise moves on and is no change to the plan", () => {
  const workout = prepared(
    [
      exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("p2", 60)]),
    ],
    [preparedItem("i-bench", "bench_press", "Bench press"), preparedItem("i-curl", "curl", "Curl")],
  );
  const state = reduce(start(workout), { type: "SKIP_ITEM" }, T0 + 1_000);

  expect(currentStep(state)?.slug).toBe("curl");
  expect(state.blocks[0]!.members[0]!.skipped).toBe("user");
  expect(isOut(state.blocks[0]!)).toBe(true);
  expect(state.plannedChanges).toEqual([]);
});

test("adding and removing sets changes what is left to do", () => {
  let state = reduce(start(), { type: "ADD_SET", setKey: "added-1" }, T0 + 1_000);
  expect(state.blocks[0]!.members[0]!.sets).toHaveLength(4);

  state = reduce(state, { type: "REMOVE_SET" }, T0 + 2_000);
  state = reduce(state, { type: "REMOVE_SET" }, T0 + 3_000);
  expect(state.blocks[0]!.members[0]!.sets.map((s) => s.key)).toEqual(["i-bench:p1", "i-bench:p2"]);
  expect(logAll(state).sets).toHaveLength(2);
});

test("moving an exercise later changes the order", () => {
  const workout = prepared(
    [
      exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("p2", 60)]),
    ],
    [preparedItem("i-bench", "bench_press", "Bench press"), preparedItem("i-curl", "curl", "Curl")],
  );
  const state = reduce(start(workout), { type: "MOVE_ITEM", itemId: "i-bench", toIndex: 1 }, T0);

  expect(state.blocks.map((b) => b.id)).toEqual(["i-curl", "i-bench"]);
  expect(currentStep(state)?.slug).toBe("curl");
});

test("pain and notes change a logged set", () => {
  let state = done(start(), T0 + 30_000);
  const id = state.lastSetId!;
  state = reduce(state, { type: "SET_PAIN", setId: id, value: 3 }, T0 + 40_000);
  state = reduce(state, { type: "SET_NOTE", setId: id, note: "Felt easy" }, T0 + 41_000);

  expect(state.sets[id]).toMatchObject({ pain: 3, note: "Felt easy", updatedAt: T0 + 41_000 });
});

test("every logged change is reported once, for persisting", () => {
  const before = start();
  const after = done(before, T0 + 30_000);

  expect(changedSets(before, after).map((s) => s.id)).toEqual([after.lastSetId]);
  expect(changedSets(after, reduce(after, { type: "REST_ADD_30" }, T0 + 31_000))).toEqual([]);
});

test("events that do not apply leave the state alone", () => {
  const state = start();
  const ignored: WorkoutEvent[] = [{ type: "REST_SKIP" }, { type: "REST_ADD_30" }];
  for (const event of ignored) expect(reduce(state, event, T0 + 1)).toBe(state);
});

test("a superset or circuit cannot grow past the plan's 20 rounds", () => {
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
        rounds: 19,
        rest_after_round_s: 60,
        members: [member("m-a", "cable_row"), member("m-b", "pushdown")],
      },
    ],
    [
      preparedItem("m-a", "cable_row", "Cable row", { group_id: "g-1" }),
      preparedItem("m-b", "pushdown", "Pushdown", { group_id: "g-1" }),
    ],
  );
  const state = reduce(start(workout), { type: "ADD_SET", setKey: "r20" }, T0 + 1_000);
  expect(state.blocks[0]!.members[0]!.sets).toHaveLength(20);
  const capped = reduce(state, { type: "ADD_SET", setKey: "r21" }, T0 + 2_000);
  expect(capped).toBe(state);
  expect(MAX_GROUP_ROUNDS).toBe(20);
});

// ---- The reward on Rest plays once per rest (spec §4.2; plan 2 Task 9)

test("REWARD_SHOWN remembers the rest's set, once, without touching the session's stamp", () => {
  const resting = done(start(), T0 + 40_000);
  expect(resting.rewardedSetId).toBeNull();

  const shown = reduce(resting, { type: "REWARD_SHOWN", setId: resting.restSetId! }, T0 + 41_000);

  expect(shown.rewardedSetId).toBe(resting.restSetId);
  // Only this phone's memory: nothing new for the server.
  expect(shown.sessionUpdatedAt).toBe(resting.sessionUpdatedAt);
  expect(changedSets(resting, shown)).toEqual([]);
  expect(reduce(shown, { type: "REWARD_SHOWN", setId: resting.restSetId! }, T0 + 42_000)).toBe(
    shown,
  );
});

test("an exercise gone from the library has a readable name, also after a swap back", () => {
  const gone = prepared(
    [exerciseItem("i-row", "cable_row", [repsSet("p1", 90)])],
    [preparedItem("i-row", "cable_row", "Cable row", { exercise: null })],
  );
  const name = (state: WorkoutState) => state.blocks[0]!.members[0]!.name;
  let state = start(gone);
  expect(name(state)).toBe("Cable row");
  state = reduce(state, { type: "SWAP", itemId: "i-row", slug: "one_arm_row" }, T0 + 1_000);
  expect(name(state)).toBe("One arm row");
  state = reduce(state, { type: "SWAP", itemId: "i-row", slug: "cable_row" }, T0 + 2_000);
  expect(name(state)).toBe("Cable row");
});

// ---- Skipping one exercise (adjust-today design §5): in a superset the partner goes on

test("skipping one half of a superset leaves the partner with its rounds and rest", () => {
  const skipped = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-a" }, T0 + 1_000);
  expect(skipped.blocks[0]!.members.map((m) => m.skipped)).toEqual(["user", null]);
  expect(isOut(skipped.blocks[0]!)).toBe(false);

  const first = done(skipped, T0 + 30_000);
  expect([first.phase, first.restEndsAt! - first.restStartedAt!]).toEqual(["rest", 60_000]);
  expect(logAll(skipped).sets.map((s) => s.slug)).toEqual([
    "lateral_raise",
    "lateral_raise",
    "lateral_raise",
  ]);
});

test("skipping the last member of a round still gives the round's rest", () => {
  const skipped = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-b" }, T0 + 1_000);
  const first = done(skipped, T0 + 30_000);

  expect(first.sets[first.lastSetId!]!.slug).toBe("face_pull");
  expect([first.phase, first.restEndsAt! - first.restStartedAt!]).toEqual(["rest", 60_000]);
});

test("skip mid-round: the partner's set of this round comes next", () => {
  let state = done(start(supersetWorkout()), T0 + 30_000);
  state = reduce(done(state, T0 + 60_000), { type: "REST_SKIP" }, T0 + 70_000);
  expect(currentStep(state)).toMatchObject({ slug: "face_pull", number: 2 });

  // Without an id: the exercise on screen.
  state = reduce(state, { type: "SKIP_ITEM" }, T0 + 80_000);
  expect(currentStep(state)).toMatchObject({ slug: "lateral_raise", number: 2 });
});

test("a half brought back catches up its rounds, each with its rest", () => {
  let state = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-a" }, T0 + 1_000);
  for (const at of [1, 2]) {
    state = reduce(done(state, T0 + at * 60_000), { type: "REST_SKIP" }, T0 + at * 60_000 + 1_000);
  }
  state = reduce(state, { type: "UNSKIP_ITEM", itemId: "m-a" }, T0 + 200_000);
  expect(currentStep(state)).toMatchObject({ slug: "face_pull", number: 1 });

  // Lateral raise has done rounds 1 and 2 already: face pull rests after each of them.
  state = done(state, T0 + 210_000);
  expect(state.phase).toBe("rest");
  state = done(reduce(state, { type: "REST_SKIP" }, T0 + 220_000), T0 + 230_000);
  expect(state.phase).toBe("rest");
  // Round 3 is done together again.
  state = done(reduce(state, { type: "REST_SKIP" }, T0 + 240_000), T0 + 250_000);
  expect([state.phase, currentStep(state)!.slug]).toEqual(["lift", "lateral_raise"]);
});

test("skipping a started exercise leaves out only the sets not logged", () => {
  let state = reduce(done(start(supersetWorkout()), T0 + 30_000), { type: "SKIP_ITEM", itemId: "m-a" }, T0 + 31_000);
  expect(Object.values(state.sets).map((s) => [s.slug, s.removed])).toEqual([["face_pull", false]]);
  const { sets, state: finished } = logAll(state, T0 + 60_000);
  expect(sets.map((s) => s.slug)).toEqual([
    "face_pull",
    "lateral_raise",
    "lateral_raise",
    "lateral_raise",
  ]);
  expect(finished.status).toBe("finished");
  state = reduce(finished, { type: "UNSKIP_ITEM", itemId: "m-a" }, T0 + 900_000);
  expect(currentStep(state)).toMatchObject({ slug: "face_pull", number: 2 });
});

test("the lift after a skip starts at the skip, not when the skipped one began", () => {
  const skipped = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-a" }, T0 + 45_000);
  expect(skipped.liftStartedAt).toBe(T0 + 45_000);
  // Skipping what is not on screen changes nothing for the lift under way.
  const other = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-b" }, T0 + 45_000);
  expect(other.liftStartedAt).toBe(T0);
});

test("time left leaves out the half that is skipped", () => {
  const state = start(supersetWorkout());
  expect(timeLeftS(state)).toBe(600);
  expect(timeLeftS(reduce(state, { type: "SKIP_ITEM", itemId: "m-b" }, T0))).toBe(300);
});
