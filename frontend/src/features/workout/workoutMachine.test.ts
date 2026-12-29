import {
  benchWorkout,
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import {
  canAddSet,
  changedSets,
  createWorkout,
  currentStep,
  isOut,
  lastSetAction,
  MAX_GROUP_ROUNDS,
  oneMoreBlock,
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

// Skipping what was left of a round (design §4: the partner goes on with the same rest).

/** Face pull's set of round 1 logged at 30 s; lateral raise, which comes at once, is on Lift. */
const midRound = (workout = supersetWorkout()) => done(start(workout), T0 + 30_000);
const skipAt = (state: WorkoutState, at: number) => reduce(state, { type: "SKIP_ITEM" }, at);

/** A circuit: a third exercise after the superset's two. */
function circuitWorkout() {
  const workout = supersetWorkout();
  const group = workout.session_template.workout.sections![0]!.items![0]!;
  if (group.type !== "group") throw new Error("not a group");
  group.members.push({ ...group.members[1]!, id: "m-c", exercise: "curl" });
  workout.items.push(preparedItem("m-c", "curl", "Curl", { group_id: "g-1" }));
  return workout;
}

test("skipping the rest of a round starts the round's rest, from its last logged set", () => {
  const before = midRound();
  expect(currentStep(before)).toMatchObject({ slug: "lateral_raise", number: 1 });
  const state = skipAt(before, T0 + 40_000);

  expect(state).toMatchObject({
    phase: "rest",
    restSetId: before.lastSetId,
    restStartedAt: T0 + 30_000,
    restEndsAt: T0 + 90_000,
  });
  expect(currentStep(state)).toMatchObject({ slug: "face_pull", number: 2 });
  // Rounds are still to come: not the place for one more.
  expect(oneMoreBlock(state)).toBeNull();
  const lifting = reduce(state, { type: "REST_ELAPSED" }, T0 + 90_000);
  expect(lifting.sets[before.lastSetId!]!.restTakenS).toBe(60);
});

test("skipping the rest of a round goes straight on when its rest is over, or is 0", () => {
  expect(skipAt(midRound(), T0 + 90_000)).toMatchObject({
    phase: "lift",
    liftStartedAt: T0 + 90_000,
  });
  const none = supersetWorkout();
  const group = none.session_template.workout.sections![0]!.items![0]!;
  if (group.type === "group") group.rest_after_round_s = 0;
  expect(skipAt(midRound(none), T0 + 40_000).phase).toBe("lift");
});

test("a rest already taken after a round does not come again when its other half is skipped", () => {
  let state = reduce(start(supersetWorkout()), { type: "SKIP_ITEM", itemId: "m-b" }, T0);
  state = reduce(done(state, T0 + 10_000), { type: "REST_SKIP" }, T0 + 12_000);
  state = reduce(state, { type: "UNSKIP_ITEM", itemId: "m-b" }, T0 + 13_000);
  expect(currentStep(state)).toMatchObject({ slug: "lateral_raise", number: 1 });
  expect(skipAt(state, T0 + 14_000).phase).toBe("lift");
});

test("skipping before anything of the round is logged gives no rest", () => {
  const state = skipAt(start(supersetWorkout()), T0 + 5_000);
  expect([state.phase, currentStep(state)!.slug]).toEqual(["lift", "lateral_raise"]);
});

test("in a circuit the next exercise of the round comes at once, the rest after the last", () => {
  const second = skipAt(midRound(circuitWorkout()), T0 + 40_000);
  expect([second.phase, currentStep(second)!.slug]).toEqual(["lift", "curl"]);
  const third = skipAt(second, T0 + 45_000);
  expect(third).toMatchObject({ phase: "rest", restEndsAt: T0 + 90_000 });
  expect(currentStep(third)).toMatchObject({ slug: "face_pull", number: 2 });
});

test("skipping the last thing to do in a superset shows the next exercise, without rest", () => {
  const after = [exerciseItem("i-2", "curl", [repsSet("p9", 60)])];
  const state = skipAt(midRound(supersetWorkout(1, { after })), T0 + 40_000);
  expect([state.phase, currentStep(state)!.slug]).toEqual(["lift", "curl"]);
});

test("Undo in the rest a skip started ends it, and writes no rest time", () => {
  const before = midRound();
  const resting = skipAt(before, T0 + 40_000);
  const back = reduce(resting, { type: "UNSKIP_ITEM", itemId: "m-b" }, T0 + 45_000);
  expect(back).toMatchObject({ phase: "lift", restSetId: null, liftStartedAt: T0 + 45_000 });
  expect(back.restEndsAt).toBeUndefined();
  expect(back.sets[before.lastSetId!]!.restTakenS).toBeNull();
  expect(currentStep(back)).toMatchObject({ slug: "lateral_raise", number: 1 });

  // Skipped again: the same rest, and its reward, once shown, stays shown.
  const shown = reduce(resting, { type: "REWARD_SHOWN", setId: before.lastSetId! }, T0 + 41_000);
  const undone = reduce(shown, { type: "UNSKIP_ITEM", itemId: "m-b" }, T0 + 45_000);
  const again = skipAt(undone, T0 + 50_000);
  expect(again).toMatchObject({ phase: "rest", restEndsAt: T0 + 90_000 });
  expect(again.rewardedSetId).toBe(again.restSetId);
});

test("Undo of a skip in another exercise's rest leaves that rest running", () => {
  const after = [exerciseItem("i-2", "curl", [repsSet("p8", 60), repsSet("p9", 60)])];
  let state = skipAt(start(supersetWorkout(1, { after })), T0);
  state = done(skipAt(state, T0 + 1_000), T0 + 30_000);
  expect(state.phase).toBe("rest");
  const back = reduce(state, { type: "UNSKIP_ITEM", itemId: "m-b" }, T0 + 32_000);
  expect([back.phase, back.restEndsAt]).toEqual(["rest", state.restEndsAt]);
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

test("bringing back an exercise with every set logged only takes the mark off", () => {
  // As in a workout kept from before: the superset was skipped as a whole, face pull was through.
  const { state: finished } = logAll(start(supersetWorkout(1)), T0 + 30_000);
  const marked: WorkoutState = {
    ...finished,
    blocks: finished.blocks.map((b) => ({
      ...b,
      members: b.members.map((m) => (m.itemId === "m-a" ? { ...m, skipped: "user" as const } : m)),
    })),
  };
  const back = reduce(marked, { type: "UNSKIP_ITEM", itemId: "m-a" }, T0 + 900_000);
  expect(back.blocks).toEqual(finished.blocks);
  expect([back.status, back.endedAt]).toEqual(["finished", finished.endedAt]);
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

// ---- One set more or fewer on the spot (adjust-today design §6)

/** Bench press (3 sets, 90 s rest), then a curl (2 sets). */
function benchThenCurl(warmups: { kg: string; reps: number }[] = []) {
  return prepared(
    [
      exerciseItem("i-bench", "bench_press", ["p1", "p2", "p3"].map((id) => repsSet(id, 90))),
      exerciseItem("i-curl", "curl", [repsSet("c1", 60), repsSet("c2", 60)]),
    ],
    [
      preparedItem("i-bench", "bench_press", "Bench press", { warmups }),
      preparedItem("i-curl", "curl", "Curl"),
    ],
  );
}

/** Logs `count` sets a minute apart; the rest after the last one is still running. */
function logSets(state: WorkoutState, count: number, from = T0): WorkoutState {
  for (let i = 1; i <= count; i++) {
    state = done(reduce(state, { type: "REST_SKIP" }, from + i * 60_000 - 1), from + i * 60_000);
  }
  return state;
}

const lifting = (state: WorkoutState, count: number) =>
  reduce(logSets(state, count), { type: "REST_SKIP" }, T0 + count * 60_000 + 30_000);
/** The last set of each member of the block on screen, as − Set takes them. */
const lastSets = (state: WorkoutState) =>
  state.blocks[state.cursor!.itemIndex]!.members.map((m) => m.sets.at(-1)!);

test("one more set after the last set goes to the exercise just done and comes next, while the rest goes on", () => {
  const resting = logSets(start(benchThenCurl()), 3);
  expect(currentStep(resting)!.slug).toBe("curl");
  const more = reduce(
    resting,
    { type: "ADD_SET", setKey: "x", blockId: oneMoreBlock(resting)!.id },
    T0 + 190_000,
  );

  expect(currentStep(more)).toMatchObject({ slug: "bench_press", number: 4, count: 4 });
  expect([more.phase, more.restEndsAt]).toEqual(["rest", resting.restEndsAt]);
  expect(more.plannedChanges).toEqual([{ type: "add_set", itemId: "i-bench" }]);
  expect(more.blocks[1]).toBe(resting.blocks[1]);
});

test("one more round after a superset's last round", () => {
  const curl = exerciseItem("i-curl", "curl", [repsSet("c1", 60)]);
  const resting = logSets(start(supersetWorkout(2, { after: [curl] })), 4);
  expect([resting.phase, currentStep(resting)!.slug]).toEqual(["rest", "curl"]);
  expect(oneMoreBlock(resting)!.id).toBe("g-1");

  const more = reduce(resting, { type: "ADD_SET", setKey: "x", blockId: "g-1" }, T0 + 250_000);
  expect(currentStep(more)).toMatchObject({ slug: "face_pull", number: 3, count: 3 });
  expect(more.blocks[0]!.members.map((m) => m.sets.length)).toEqual([3, 3]);
});

test("no 'one more' after a warm-up, mid-exercise, at 20 rounds, or once it was added", () => {
  expect(oneMoreBlock(start(benchThenCurl()))).toBeNull(); // no rest running
  expect(oneMoreBlock(logSets(start(benchThenCurl([{ kg: "20.000", reps: 10 }])), 1))).toBeNull();
  expect(oneMoreBlock(logSets(start(benchThenCurl()), 2))).toBeNull();

  const curl = exerciseItem("i-curl", "curl", [repsSet("c1", 60)]);
  const longest = supersetWorkout(MAX_GROUP_ROUNDS, { after: [curl] });
  const full = logSets(start(longest), 2 * MAX_GROUP_ROUNDS);
  expect(currentStep(full)!.slug).toBe("curl");
  expect([oneMoreBlock(full), canAddSet(full, "g-1")]).toEqual([null, false]);

  const last = logSets(start(benchThenCurl()), 3);
  const added = reduce(last, { type: "ADD_SET", setKey: "x", blockId: "i-bench" }, T0 + 190_000);
  expect(oneMoreBlock(added)).toBeNull();
  // The set just logged was taken out again: it is open, so there is no last set done.
  const removed = reduce(last, { type: "SET_REMOVE", setId: last.lastSetId! }, T0 + 190_000);
  expect(oneMoreBlock(removed)).toBeNull();
});

test("a set cannot be added to an exercise that is skipped", () => {
  const skipped = reduce(lifting(start(), 1), { type: "SKIP_ITEM" }, T0 + 100_000);
  expect(skipped.status).toBe("finished");
  expect(canAddSet(skipped, "i-bench")).toBe(false);
  expect(reduce(skipped, { type: "ADD_SET", setKey: "x" }, T0 + 110_000)).toBe(skipped);
});

test("lastSetAction: 'remove' with 2 or 3 sets and the last not logged", () => {
  expect(lastSetAction(start(benchThenCurl()))).toBe("remove"); // 0 of 3 logged
  expect(lastSetAction(lifting(start(benchThenCurl()), 2))).toBe("remove");
  expect(lastSetAction(lifting(start(benchThenCurl()), 3))).toBe("remove"); // curl, 2 sets
  // An earlier set taken out again: the last one still goes, not the one on screen.
  const state = lifting(start(benchThenCurl()), 1);
  const again = reduce(state, { type: "SET_REMOVE", setId: state.lastSetId! }, T0 + 100_000);
  expect(currentStep(again)!.number).toBe(1);
  const fewer = reduce(again, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 110_000);
  expect(fewer.blocks[0]!.members[0]!.sets.map((s) => s.prescriptionId)).toEqual(["p1", "p2"]);
});

test("lastSetAction: 'skip' with one set and nothing logged", () => {
  let state = start(benchThenCurl());
  for (let i = 0; i < 2; i++) state = reduce(state, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 1_000);
  expect(currentStep(state)).toMatchObject({ slug: "bench_press", number: 1, count: 1 });
  expect(lastSetAction(state)).toBe("skip");
  // The only set never goes: that would leave an exercise without any.
  expect(reduce(state, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 2_000)).toBe(state);
});

test("lastSetAction: null on a warm-up, with one side of the last set logged, and with a partner's set of the last round logged", () => {
  expect(lastSetAction(start(benchThenCurl([{ kg: "20.000", reps: 10 }])))).toBeNull();

  const each = ["p1", "p2"].map((id) => repsSet(id, 45, { side: "each" }));
  const row = prepared(
    [exerciseItem("i-row", "one_arm_row", each)],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );
  expect(lastSetAction(lifting(start(row), 2))).toBe("remove");
  expect(lastSetAction(lifting(start(row), 3))).toBeNull();

  expect(lastSetAction(lifting(start(supersetWorkout(2)), 2))).toBe("remove");
  expect(lastSetAction(lifting(start(supersetWorkout(2)), 3))).toBeNull();
  expect(lastSetAction(logAll(start()).state)).toBeNull(); // finished
});

test("lastSetAction: null when the last set is logged and an earlier one was taken out again", () => {
  const state = logSets(start(benchThenCurl()), 3);
  const first = Object.values(state.sets).find((s) => s.setIndex === 0)!;
  const again = reduce(state, { type: "SET_REMOVE", setId: first.id }, T0 + 200_000);
  expect(currentStep(again)).toMatchObject({ slug: "bench_press", number: 1 });
  expect(lastSetAction(again)).toBeNull();
  expect(reduce(again, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 210_000)).toBe(again);
});

test("removing the last set left moves on; PUT_BACK_SET returns to it with its figures", () => {
  let before = lifting(start(benchThenCurl()), 2);
  before = reduce(before, { type: "ADJUST", field: "kg", value: "57.500" }, T0 + 160_000);
  const sets = lastSets(before);
  const moved = reduce(before, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 170_000);
  expect(currentStep(moved)!.slug).toBe("curl");
  expect(moved.liftStartedAt).toBe(T0 + 170_000);
  expect(moved.plannedChanges).toEqual([{ type: "remove_set", itemId: "i-bench" }]);

  const back = reduce(moved, { type: "PUT_BACK_SET", blockId: "i-bench", sets }, T0 + 180_000);
  expect(currentStep(back)).toEqual(currentStep(before));
  expect(currentStep(back)!.values.kg).toBe("57.500");
  expect(back.plannedChanges).toEqual(before.plannedChanges);
  // Once only.
  expect(reduce(back, { type: "PUT_BACK_SET", blockId: "i-bench", sets }, T0 + 181_000)).toBe(back);
});

test("removing the last set of the workout finishes it, and PUT_BACK_SET reopens it", () => {
  const before = lifting(start(), 2);
  const finished = reduce(before, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 170_000);
  expect(finished.status).toBe("finished");

  const event = { type: "PUT_BACK_SET", blockId: "i-bench", sets: lastSets(before) } as const;
  const back = reduce(finished, event, T0 + 180_000);
  expect(back).toMatchObject({ status: "active", phase: "lift", endedAt: null });
  expect(currentStep(back)).toEqual(currentStep(before));
  expect(Object.values(back.sets).filter((s) => !s.removed)).toHaveLength(2);
});

test("a round put back goes to both exercises, also when nothing counts any more", () => {
  let state = logSets(start(supersetWorkout(2)), 2);
  state = reduce(state, { type: "REST_SKIP" }, T0 + 130_000);
  const sets = lastSets(state);
  const finished = reduce(state, { type: "REMOVE_SET", blockId: "g-1" }, T0 + 140_000);
  expect(finished.status).toBe("finished");
  const back = reduce(finished, { type: "PUT_BACK_SET", blockId: "g-1", sets }, T0 + 150_000);
  expect(back.blocks[0]!.members.map((m) => m.sets.length)).toEqual([2, 2]);
  expect(currentStep(back)).toMatchObject({ slug: "face_pull", number: 2 });
  // A set for one of the two only is refused: a round is done together.
  const half = { type: "PUT_BACK_SET", blockId: "g-1", sets: sets.slice(1) } as const;
  expect(reduce(finished, half, T0 + 150_000)).toBe(finished);

  const lone = reduce(start(), { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 1_000);
  const empty = reduce(lone, { type: "FINISH" }, T0 + 2_000);
  expect(empty.phase).toBe("empty");
  const third = start().blocks[0]!.members[0]!.sets.slice(-1);
  const again = reduce(empty, { type: "PUT_BACK_SET", blockId: "i-bench", sets: third }, T0 + 3_000);
  expect(currentStep(again)).toMatchObject({ number: 1, count: 3 });
});

test("a set put back after another was added takes the next number, so none is there twice", () => {
  const before = lifting(start(), 2);
  const sets = lastSets(before);
  let state = reduce(before, { type: "REMOVE_SET", blockId: "i-bench" }, T0 + 170_000);
  state = reduce(state, { type: "ADD_SET", setKey: "x" }, T0 + 175_000);
  state = reduce(state, { type: "PUT_BACK_SET", blockId: "i-bench", sets }, T0 + 180_000);
  expect(state.blocks[0]!.members[0]!.sets.map((s) => s.index)).toEqual([0, 1, 2, 3]);
});

test("rounds put back never go past the plan's 20", () => {
  let state = start(supersetWorkout(MAX_GROUP_ROUNDS));
  const sets = lastSets(state);
  state = reduce(state, { type: "REMOVE_SET", blockId: "g-1" }, T0 + 1_000);
  state = reduce(state, { type: "ADD_SET", setKey: "x", blockId: "g-1" }, T0 + 2_000);
  expect(reduce(state, { type: "PUT_BACK_SET", blockId: "g-1", sets }, T0 + 3_000)).toBe(state);
});
