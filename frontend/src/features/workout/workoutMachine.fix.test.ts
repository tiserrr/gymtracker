// Fixing, removing and bringing back logged sets, and how a workout ends (spec §4.3, §4.4, §4.6;
// plan 2 Task 4). The workout here is invented: bench press, 3 sets with 90 s rests, unless a
// test builds another.
import {
  benchWorkout,
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import {
  createWorkout,
  currentStep,
  finishTimeS,
  liveSets,
  reduce,
  settleLoaded,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const MIN = 60_000;

function start(preparedWorkout = benchWorkout()): WorkoutState {
  const state = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: preparedWorkout });
  return reduce(state, { type: "START" }, T0);
}

const act = (state: WorkoutState, event: WorkoutEvent, now: number) => reduce(state, event, now);
const setDone = (state: WorkoutState, setId: string, now: number) =>
  act(state, { type: "SET_DONE", setId }, now);
const skipRest = (state: WorkoutState, now: number) => act(state, { type: "REST_SKIP" }, now);

/** Bench, two sets logged (a, b); the rest after b is running. */
function twoLoggedResting(): WorkoutState {
  let state = setDone(start(), "a", T0 + 1 * MIN);
  state = skipRest(state, T0 + 2 * MIN);
  return setDone(state, "b", T0 + 3 * MIN);
}

/** Bench, all three sets logged: finished at T0 + 5 min. */
function finishedBench(): WorkoutState {
  let state = twoLoggedResting();
  state = skipRest(state, T0 + 4 * MIN);
  return setDone(state, "c", T0 + 5 * MIN);
}

/** Two exercises, bench then curl, one set each. */
function benchAndCurl() {
  return prepared(
    [
      exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)]),
      exerciseItem("i-curl", "curl", [repsSet("p2", 60)]),
    ],
    [preparedItem("i-bench", "bench_press", "Bench press"), preparedItem("i-curl", "curl", "Curl")],
  );
}

// ---- liveSets and the removed flag

test("a logged set is not removed; liveSets lists the live ones, oldest first", () => {
  const state = act(twoLoggedResting(), { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 1);

  expect(state.sets.b!.removed).toBe(false);
  expect(state.sets.a!.removed).toBe(true);
  expect(liveSets(state).map((s) => s.id)).toEqual(["b"]);
  expect(liveSets(finishedBench()).map((s) => s.id)).toEqual(["a", "b", "c"]);
});

// ---- SET_EDIT

test("editing a set changes its figures, keeps pain, note and times, and raises updatedAt", () => {
  let state = twoLoggedResting();
  state = act(state, { type: "SET_PAIN", setId: "a", value: 2 }, T0 + 3 * MIN + 1);
  state = act(state, { type: "SET_NOTE", setId: "a", note: "Grip slipped" }, T0 + 3 * MIN + 2);
  const before = state.sets.a!;

  const edited = act(
    state,
    { type: "SET_EDIT", setId: "a", values: { kg: "80.000", reps: 6 } },
    T0 + 3 * MIN + 3,
  );

  expect(edited.sets.a).toEqual({
    ...before,
    kg: "80.000",
    reps: 6,
    updatedAt: T0 + 3 * MIN + 3,
  });
  expect(edited.phase).toBe("rest"); // the rest goes on
  expect(edited.restEndsAt).toBe(state.restEndsAt);
});

test("editing an unknown set returns the same state", () => {
  const state = twoLoggedResting();
  expect(act(state, { type: "SET_EDIT", setId: "nope", values: { reps: 1 } }, T0 + 9 * MIN)).toBe(
    state,
  );
});

test("a finished workout can still be edited, removed from and restored", () => {
  let state = finishedBench();
  state = act(state, { type: "SET_EDIT", setId: "a", values: { kg: "80.000" } }, T0 + 9 * MIN);
  expect(state.sets.a!.kg).toBe("80.000");

  state = act(state, { type: "SET_REMOVE", setId: "b" }, T0 + 9 * MIN + 1);
  expect(state.sets.b!.removed).toBe(true);

  state = act(state, { type: "SET_RESTORE", setId: "b" }, T0 + 9 * MIN + 2);
  expect(state.sets.b!.removed).toBe(false);
  expect(state.status).toBe("finished");
  expect(state.endedAt).toBe(T0 + 5 * MIN);
});

// ---- Whatever empties the cursor ends the workout

test("skipping the last open exercise finishes the workout", () => {
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = skipRest(state, T0 + 2 * MIN);
  state = act(state, { type: "SKIP_ITEM" }, T0 + 3 * MIN);

  expect(state).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 3 * MIN });
  expect(state.cursor).toBeNull();
});

test("skipping the last thing to do finishes, and bringing it back reopens", () => {
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = skipRest(state, T0 + 2 * MIN);
  const finished = act(state, { type: "SKIP_ITEM", itemId: "i-curl" }, T0 + 3 * MIN);
  expect(finished.status).toBe("finished");

  const back = act(finished, { type: "UNSKIP_ITEM", itemId: "i-curl" }, T0 + 4 * MIN);
  expect(back).toMatchObject({ status: "active", phase: "lift", endedAt: null });
  expect(currentStep(back)).toEqual(currentStep(state));
  expect(Object.keys(back.sets)).toEqual(["a"]);
});

test("removing the last open (unlogged) set finishes the workout", () => {
  let state = twoLoggedResting();
  state = skipRest(state, T0 + 4 * MIN);
  state = act(state, { type: "REMOVE_SET" }, T0 + 5 * MIN);

  expect(state).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 5 * MIN });
  expect(state.blocks[0]!.members[0]!.sets).toHaveLength(2);
});

test("skipping everything with nothing logged gives empty, and bringing one back gives lift", () => {
  let state = act(start(benchAndCurl()), { type: "SKIP_ITEM" }, T0 + MIN);
  state = act(state, { type: "SKIP_ITEM" }, T0 + 2 * MIN);

  expect(state).toMatchObject({ status: "active", phase: "empty", endedAt: null, cursor: null });
  // Adding a set is not offered there; "Go on" has nothing to go to.
  expect(act(state, { type: "ADD_SET", setKey: "x" }, T0 + 3 * MIN)).toBe(state);
  expect(act(state, { type: "RESUME_EMPTY" }, T0 + 3 * MIN)).toBe(state);

  const back = act(state, { type: "UNSKIP_ITEM", itemId: "i-curl" }, T0 + 4 * MIN);
  expect(back).toMatchObject({ status: "active", phase: "lift", liftStartedAt: T0 + 4 * MIN });
  expect(currentStep(back)?.slug).toBe("curl");
  expect(back.blocks.map((b) => b.members[0]!.skipped)).toEqual(["user", null]);
  // Neither skipping nor bringing back is a change to the plan.
  expect(back.plannedChanges).toEqual([]);
});

test("finishing early marks what is left unlogged", () => {
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = act(state, { type: "FINISH" }, T0 + 2 * MIN);

  expect(state).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 2 * MIN });
  expect(state.blocks.map((b) => b.members[0]!.skipped)).toEqual([null, "unlogged"]);
});

test("finishing early marks only the members without a set as unlogged", () => {
  const state = act(setDone(start(supersetWorkout(2)), "a1", T0 + MIN), { type: "FINISH" }, T0 + 2 * MIN);
  expect(state.blocks[0]!.members.map((m) => m.skipped)).toEqual([null, "unlogged"]);
});

test("Finish with nothing logged gives empty, marks nothing unlogged, and Go on goes back", () => {
  const state = act(start(benchAndCurl()), { type: "FINISH" }, T0 + MIN);

  expect(state).toMatchObject({ status: "active", phase: "empty", endedAt: null });
  expect(state.blocks.map((b) => b.members[0]!.skipped)).toEqual([null, null]);
  expect(act(state, { type: "SET_DONE", setId: "a" }, T0 + 2 * MIN)).toBe(state);

  const resumed = act(state, { type: "RESUME_EMPTY" }, T0 + 2 * MIN);
  expect(resumed).toMatchObject({ phase: "lift", status: "active", liftStartedAt: T0 + 2 * MIN });
  expect(currentStep(resumed)?.slug).toBe("bench_press");
  expect(act(resumed, { type: "RESUME_EMPTY" }, T0 + 3 * MIN)).toBe(resumed);
});

test("Finish with only removed sets gives empty too", () => {
  let state = setDone(start(), "a", T0 + MIN);
  state = act(state, { type: "SET_REMOVE", setId: "a" }, T0 + 2 * MIN);
  state = act(state, { type: "FINISH" }, T0 + 3 * MIN);

  expect(state).toMatchObject({ status: "active", phase: "empty", restEndsAt: undefined });
});

test("adding a set to a finished workout reopens it", () => {
  const state = act(finishedBench(), { type: "ADD_SET", setKey: "extra" }, T0 + 9 * MIN);

  expect(state).toMatchObject({
    status: "active",
    endedAt: null,
    phase: "lift",
    liftStartedAt: T0 + 9 * MIN,
  });
  expect(currentStep(state)).toMatchObject({ slug: "bench_press", number: 4 });
  expect(state.sessionUpdatedAt).toBeGreaterThan(finishedBench().sessionUpdatedAt);

  // Logging it finishes again, at the new time.
  const again = setDone(state, "d", T0 + 10 * MIN);
  expect(again).toMatchObject({ status: "finished", endedAt: T0 + 10 * MIN });
});

test("bringing back an exercise of a finished workout reopens it", () => {
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = act(state, { type: "FINISH" }, T0 + 2 * MIN);

  const reopened = act(state, { type: "UNSKIP_ITEM", itemId: "i-curl" }, T0 + 3 * MIN);
  expect(reopened).toMatchObject({ status: "active", endedAt: null, phase: "lift" });
  expect(currentStep(reopened)?.slug).toBe("curl");
  // Bringing back what is not skipped does nothing.
  expect(act(reopened, { type: "UNSKIP_ITEM", itemId: "i-bench" }, T0 + 4 * MIN)).toBe(reopened);
});

test("a finished workout ignores the events of a running one", () => {
  const state = finishedBench();
  const ignored: WorkoutEvent[] = [
    { type: "SET_DONE", setId: "z" },
    { type: "SKIP_ITEM" },
    { type: "REMOVE_SET" },
    { type: "FINISH" },
    { type: "RESUME_EMPTY" },
    { type: "REST_SKIP" },
  ];
  for (const event of ignored) expect(act(state, event, T0 + 9 * MIN)).toBe(state);
});

test("a workout an older version left done but active loads as finished at its last set", () => {
  // The version before this plan stopped at "done" and waited for Finish.
  const old: WorkoutState = {
    ...finishedBench(),
    status: "active",
    endedAt: null,
    sessionUpdatedAt: T0,
  };
  const loaded = settleLoaded(old);

  expect(loaded).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 5 * MIN });
  expect(loaded.sessionUpdatedAt).toBeGreaterThan(old.sessionUpdatedAt); // to be sent
  // Anything else loads as it is.
  expect(settleLoaded(twoLoggedResting())).toEqual(twoLoggedResting());
  const nothingLogged = { ...start(), cursor: null, phase: "done" as const };
  expect(settleLoaded(nothingLogged)).toMatchObject({ status: "active", phase: "lift" });
});

// ---- SET_REMOVE and SET_RESTORE

test("a removed set becomes the next to do", () => {
  let state = twoLoggedResting();
  state = skipRest(state, T0 + 4 * MIN);
  expect(currentStep(state)?.number).toBe(3);

  state = act(state, { type: "SET_REMOVE", setId: "a" }, T0 + 4 * MIN + 1);
  expect(state.phase).toBe("lift");
  expect(currentStep(state)?.number).toBe(1);
});

test("removing the last logged set makes the one before it the last", () => {
  const state = act(twoLoggedResting(), { type: "SET_REMOVE", setId: "b" }, T0 + 3 * MIN + 1);
  expect(state.lastSetId).toBe("a");

  const none = act(state, { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 2);
  expect(none.lastSetId).toBeNull();
  // Removing twice changes nothing.
  expect(act(none, { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 3)).toBe(none);
});

test("a set removed during its rest: the rest goes on, and after it that set is shown", () => {
  const resting = twoLoggedResting();
  const aRest = resting.sets.a!.restTakenS;
  expect(resting.restSetId).toBe("b");

  const removed = act(resting, { type: "SET_REMOVE", setId: "b" }, T0 + 3 * MIN + 10_000);
  expect(removed.phase).toBe("rest");
  expect(removed.restEndsAt).toBe(resting.restEndsAt);
  expect(removed.restStartedAt).toBe(resting.restStartedAt);

  const after = skipRest(removed, T0 + 4 * MIN);
  expect(after.phase).toBe("lift");
  expect(after.restSetId).toBeNull();
  expect(currentStep(after)?.number).toBe(2);
  // The rest belonged to the removed set: nothing is written, the earlier set keeps its own.
  expect(after.sets.a!.restTakenS).toBe(aRest);
  expect(after.sets.b!.restTakenS).toBeNull();
});

test("a rest is written to its own set only", () => {
  const resting = act(twoLoggedResting(), { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 1);
  const after = skipRest(resting, T0 + 4 * MIN);

  expect(after.sets.b!.restTakenS).toBe(60);
  expect(after.sets.a!.restTakenS).toBe(60); // its own rest, taken before
});

test("removing from a finished workout only removes", () => {
  const finished = finishedBench();
  const state = act(finished, { type: "SET_REMOVE", setId: "b" }, T0 + 9 * MIN);

  expect(state).toMatchObject({ status: "finished", phase: "done", cursor: null });
  expect(state.endedAt).toBe(finished.endedAt);
});

test("a finished workout with every set removed stays finished", () => {
  let state = finishedBench();
  for (const id of ["a", "b", "c"]) {
    state = act(state, { type: "SET_REMOVE", setId: id }, T0 + 9 * MIN);
  }

  expect(liveSets(state)).toEqual([]);
  expect(state).toMatchObject({ status: "finished", phase: "done", lastSetId: null });
});

test("restoring a set puts it back, unless its step was logged again meanwhile", () => {
  let state = act(twoLoggedResting(), { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 1);
  const restored = act(state, { type: "SET_RESTORE", setId: "a" }, T0 + 3 * MIN + 2);
  expect(restored.sets.a!.removed).toBe(false);
  expect(liveSets(restored).map((s) => s.id)).toEqual(["a", "b"]);

  // Logged again in its place: bringing the old one back would make two of one step.
  state = skipRest(state, T0 + 4 * MIN);
  state = setDone(state, "a2", T0 + 5 * MIN);
  expect(state.sets.a2!.stepKey).toBe(state.sets.a!.stepKey);
  expect(act(state, { type: "SET_RESTORE", setId: "a" }, T0 + 6 * MIN)).toBe(state);
  // Restoring what is not removed, or unknown, does nothing either.
  expect(act(state, { type: "SET_RESTORE", setId: "b" }, T0 + 6 * MIN)).toBe(state);
  expect(act(state, { type: "SET_RESTORE", setId: "nope" }, T0 + 6 * MIN)).toBe(state);
});

test("restoring a set that fills the last open step finishes the workout", () => {
  let state = act(twoLoggedResting(), { type: "SET_REMOVE", setId: "a" }, T0 + 3 * MIN + 1);
  state = skipRest(state, T0 + 4 * MIN);
  state = act(state, { type: "REMOVE_SET" }, T0 + 4 * MIN + 1); // set 3 is no longer planned
  expect(currentStep(state)?.number).toBe(1);

  state = act(state, { type: "SET_RESTORE", setId: "a" }, T0 + 5 * MIN);
  expect(state).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 5 * MIN });
});

test("a superset with one half removed goes back to that member", () => {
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
  let state = setDone(start(workout), "a1", T0 + MIN);
  state = setDone(state, "b1", T0 + 2 * MIN);
  state = skipRest(state, T0 + 3 * MIN);
  state = setDone(state, "a2", T0 + 4 * MIN);
  expect(currentStep(state)).toMatchObject({ slug: "pushdown", cursor: { setIndex: 1 } });

  state = act(state, { type: "SET_REMOVE", setId: "b1" }, T0 + 5 * MIN);
  expect(currentStep(state)).toMatchObject({ slug: "pushdown", cursor: { setIndex: 0 } });
});

test("a one-sided set with one side removed asks for that side", () => {
  const workout = prepared(
    [
      exerciseItem("i-row", "one_arm_row", [
        repsSet("p1", 45, { side: "each" }),
        repsSet("p2", 45, { side: "each" }),
      ]),
    ],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );
  let state = setDone(start(workout), "r1", T0 + MIN); // right
  state = setDone(state, "l1", T0 + 2 * MIN); // left, then rest
  state = skipRest(state, T0 + 3 * MIN);
  expect(currentStep(state)).toMatchObject({ number: 2, side: "right" });

  state = act(state, { type: "SET_REMOVE", setId: "l1" }, T0 + 4 * MIN);
  expect(currentStep(state)).toMatchObject({ number: 1, side: "left" });
});

// ---- The time on Finish

test("the time on Finish is at most 24 hours", () => {
  expect(finishTimeS(finishedBench())).toBe(5 * 60);

  // Left open overnight, then finished the next evening (Review Focus 3).
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = act(state, { type: "FINISH" }, T0 + 26 * 60 * MIN);
  expect(finishTimeS(state)).toBe(24 * 60 * 60);

  expect(finishTimeS(start())).toBe(0); // not finished
});

// ---- Review fixes (Task 4, round 1)

test("adding a set where there is nothing to copy leaves a finished workout as it is", () => {
  // Only warm-ups: no working set to copy.
  const warmupsOnly = prepared(
    [exerciseItem("i-bench", "bench_press", [])],
    [preparedItem("i-bench", "bench_press", "Bench press", { warmups: [{ kg: "20.000", reps: 10 }] })],
  );
  const finished = setDone(start(warmupsOnly), "w", T0 + MIN);
  expect(finished.status).toBe("finished");

  expect(act(finished, { type: "ADD_SET", setKey: "extra" }, T0 + 9 * MIN)).toBe(finished);
});

test("a workout that ends during a rest still writes that rest to its set", () => {
  // The last open exercise skipped while resting.
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  expect(state.phase).toBe("rest");
  const skipped = act(state, { type: "SKIP_ITEM" }, T0 + MIN + 40_000);
  expect(skipped.status).toBe("finished");
  expect(skipped.sets.a!.restTakenS).toBe(40);

  // Finish now, while resting.
  state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  const finished = act(state, { type: "FINISH" }, T0 + MIN + 25_000);
  expect(finished.status).toBe("finished");
  expect(finished.sets.a!.restTakenS).toBe(25);
});

test("a set removed while lifting starts the lift of its step again now", () => {
  let state = twoLoggedResting();
  state = skipRest(state, T0 + 4 * MIN);
  expect(state.liftStartedAt).toBe(T0 + 4 * MIN);

  state = act(state, { type: "SET_REMOVE", setId: "a" }, T0 + 6 * MIN);
  expect(state.liftStartedAt).toBe(T0 + 6 * MIN);
  expect(setDone(state, "a2", T0 + 7 * MIN).sets.a2!.startedAt).toBe(T0 + 6 * MIN);
});

test("removing a set that does not move the cursor leaves the lift's start alone", () => {
  // Bench skipped after its set: removing that set frees nothing to do, so curl stays.
  let state = setDone(start(benchAndCurl()), "a", T0 + MIN);
  state = skipRest(state, T0 + 2 * MIN);
  state = act(state, { type: "SKIP_ITEM", itemId: "i-bench" }, T0 + 3 * MIN);
  const lifting = state.liftStartedAt;

  state = act(state, { type: "SET_REMOVE", setId: "a" }, T0 + 5 * MIN);
  expect(currentStep(state)?.slug).toBe("curl");
  expect(state.liftStartedAt).toBe(lifting);
});
