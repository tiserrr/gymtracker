import type { Today } from "../api/queries";
import { createWorkout, currentStep, reduce, settleLoaded } from "../features/workout/workoutMachine";
import { saveChange } from "../features/workout/workoutStore";
import { fakeMe } from "../test/render";
import { benchWorkout, exerciseSummary, listedExercise } from "../test/workoutFixtures";
import { cachedPrepared, db, type PreparedRecord, type SessionRecord, type SetRecord } from "./db";
import keptPrepared from "./kept/prepared.json";
import keptToday from "./kept/today.json";
import keptSets from "./kept/sets.json";
import keptWorkout from "./kept/workout.json";
import keptBeforeMemberSkip from "./kept/workout-before-member-skip.json";
import keptBeforePrefill from "./kept/workout-before-prefill.json";
import keptBeforeSwapAny from "./kept/workout-before-swap-any.json";
import { listWorkouts, loadSession, pending, renameSet } from "./queue";
import { toSessionUpsert, toSetUpsert } from "./sync";
import { giveOwners, OWNERS_GIVEN, readKeptToday, readPrepared, readSet, readToday, readWorkout } from "./upgrade";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

/** What an answer from before the server named the sessions it counted reads as. */
const NO_IDS = { done_sessions: [], rotated_from: null };

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

test("a Today answer kept by an older version gets an empty week", () => {
  const old = {
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "A", name: "Day A", predicted_s: 3600, reason: "weekday" }],
    active_session_id: null,
    unseen_agent_changes: [],
  };

  expect(readToday(old)).toEqual({ ...old, week: [], next: null, done_this_week: 0, ...NO_IDS });
});

test("a Today answer kept by this version is read as it is", () => {
  const current: Today = {
    plan_id: PLAN_ID,
    workouts: [],
    week: [
      {
        workout_id: "A",
        name: "Day A",
        weekday: 0,
        predicted_s: 3600,
        state: "done",
        done_on: "2026-12-14",
      },
    ],
    next: { workout_id: "A", date: "2026-12-21" },
    done_this_week: 1,
    done_sessions: ["s-1"],
    rotated_from: null,
    active_session_id: null,
    unseen_agent_changes: [],
  };

  expect(readToday(current)).toEqual(current);
});

// `kept/today.json` is the `today` record as the version before plan 3 wrote it. Which workouts it
// counts is not known (`finished: null`); `offline/today.ts` then takes it to count none here.
test("a Today record kept by the previous version names no sessions", () => {
  expect(readKeptToday(keptToday)).toEqual({
    date: keptToday.date,
    today: { ...keptToday.today, ...NO_IDS },
    finished: null,
  });
  const finished = { "s-1": { sessionId: "s-1", planId: PLAN_ID, workoutId: "A", startedAt: T0 } };
  const current = { ...readKeptToday(keptToday), finished };
  expect(readKeptToday(current)).toEqual(current);
});

// ---- The workout stores (plan 2 Task 4)
//
// The JSON files in `kept/` are what the version before plan 2 wrote to IndexedDB, record for
// record: a prepared workout Today kept for later, a workout half done (two sets logged, the
// rest after the second running) and its two sets. Invented data.

const SESSION = "00000000-0000-4000-8000-0000000000c1";

test("a prepared workout kept by an older version knows no marks, totals or stacks", () => {
  const prepared = readPrepared(keptPrepared.prepared);

  expect(prepared.totals).toBeNull(); // not known: never a zero that would win the first plates
  expect(prepared.stacks).toEqual([]);
  expect(prepared.items.map((i) => [i.marks, i.substitute_marks])).toEqual([[null, {}]]);
  expect(prepared.session_template).toEqual(keptPrepared.prepared.session_template);
});

test("a prepared workout kept without pace gets 3 seconds per rep and 60 seconds of setup", () => {
  expect(readPrepared(keptPrepared.prepared).pace).toEqual({ seconds_per_rep: 3, setup_s: 60 });
  const own = { seconds_per_rep: 4, setup_s: 90 };
  expect(readPrepared({ ...keptPrepared.prepared, pace: own }).pace).toEqual(own);
});

test("a substitute kept by a version before its reason has none, and is not held", () => {
  const leg = { ...exerciseSummary("leg_press", "Leg press") }; // neither reason nor held
  const old = {
    ...keptPrepared.prepared,
    items: keptPrepared.prepared.items.map((i) => ({ ...i, substitutes: [leg] })),
  };
  expect(readPrepared(old).items[0]!.substitutes).toEqual([{ ...leg, reason: null, held: null }]);
  // Kept with its reason, before the server said whether it is held.
  const later = { ...old, items: old.items.map((i) => ({ ...i, substitutes: [{ ...leg, reason: "Why" }] })) };
  expect(readPrepared(later).items[0]!.substitutes).toEqual([{ ...leg, reason: "Why", held: null }]);
});

test("a prepared workout kept by this version is read as it is", () => {
  const current = benchWorkout();
  expect(readPrepared(current)).toEqual(current);
});

test("a workout and sets kept by an older version get restSetId and removed", () => {
  const state = readWorkout(keptWorkout.state);
  // It was resting after its last set: that rest is the last set's, as the old version had it.
  expect(state.restSetId).toBe(keptWorkout.state.lastSetId);
  expect(state.prepared.totals).toBeNull();
  expect(readWorkout({ ...keptWorkout.state, phase: "lift" }).restSetId).toBeNull();

  expect(keptSets.map((r) => readSet(r.set).removed)).toEqual([false, false]);
  const removed = { ...keptSets[0]!.set, removed: true };
  expect(readSet(removed)).toEqual(removed);
});

/** Put the kept records into this device's database as the older version left them. */
async function keepOldRecords() {
  const store = await db();
  await store.put("prepared", keptPrepared as unknown as PreparedRecord);
  await store.put("sessions", keptWorkout as unknown as SessionRecord);
  for (const record of keptSets) await store.put("sets", record as unknown as SetRecord);
  // As on the first start of this version.
  await store.delete("meta", OWNERS_GIVEN);
  await giveOwners(store);
}

test("a rest running in a workout kept by an older version stays on its set under a new id", async () => {
  await keepOldRecords();
  await renameSet(keptWorkout.state.lastSetId, "set-new"); // after an id conflict

  const { phase, lastSetId, restSetId } = (await loadSession(SESSION))!;
  expect({ phase, lastSetId, restSetId }).toEqual({
    phase: "rest",
    lastSetId: "set-new",
    restSetId: "set-new",
  });
});

test("an unfinished workout kept by an older version loads, goes on and finishes", async () => {
  await keepOldRecords();

  let state = (await loadSession(SESSION))!;
  expect(state.phase).toBe("rest");
  expect(Object.keys(state.sets)).toHaveLength(2);
  const restEnd = keptWorkout.state.restEndsAt;

  state = reduce(state, { type: "REST_ELAPSED" }, restEnd);
  expect(state.sets[keptWorkout.state.lastSetId]!.restTakenS).toBe(90);
  const before = state;
  const third = "00000000-0000-4000-8000-0000000000d3";
  state = reduce(state, { type: "SET_DONE", setId: third }, restEnd + 40_000);
  expect(state).toMatchObject({ status: "finished", endedAt: restEnd + 40_000 });
  await saveChange(before, state);

  const waiting = await pending();
  expect(waiting.sessions.map((r) => toSessionUpsert(r.state).status)).toEqual(["finished"]);
  expect(waiting.sets.map((r) => toSetUpsert(r.set, r.sessionId).deleted)).toEqual([
    false,
    false,
    false,
  ]);
  // Nothing kept was dropped on the way.
  expect((await listWorkouts()).map((w) => Object.keys(w.state.sets).length)).toEqual([3]);
});

test("a prepared workout kept by an older version starts offline and finishes", async () => {
  await keepOldRecords();
  const prepared = (await cachedPrepared("00000000-0000-4000-8000-0000000000b1", "w-a"))!;
  expect(prepared.totals).toBeNull();

  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-new", planId: "plan-1", prepared });
  state = reduce(state, { type: "START" }, T0);
  for (const [i, id] of ["x1", "x2", "x3"].entries()) {
    state = reduce(state, { type: "SET_DONE", setId: id }, T0 + (i + 1) * 60_000);
    state = reduce(state, { type: "REST_SKIP" }, T0 + (i + 1) * 60_000 + 30_000);
  }
  expect(state).toMatchObject({ status: "finished", endedAt: T0 + 3 * 60_000 });
});

test("a workout kept before the reward was remembered has shown no reward yet", () => {
  expect(readWorkout(keptWorkout.state).rewardedSetId).toBeNull();
  expect(readWorkout({ ...keptWorkout.state, rewardedSetId: "set-9" }).rewardedSetId).toBe("set-9");
});

// ---- Sets that follow the set before (the "Prefill" order in workoutMachine.ts)
//
// `kept/workout-before-prefill.json` is a workout as the version before it kept it: two bench
// sets logged at 52.5 kg x 8 and the third set, with no suggestion or last time, set by the
// user to 57.5 kg x 6. That version did not mark what the user changed, so every set it kept
// counts as changed by the user and keeps its figures.

test("a planned set kept before user changes were marked counts as changed", () => {
  const state = readWorkout(keptBeforePrefill.state);
  const sets = state.blocks[0]!.members[0]!.sets;
  expect(sets.map((s) => s.adjusted)).toEqual([true, true, true]);
  expect(sets[2]!.values).toEqual(keptBeforePrefill.state.blocks[0]!.members[0]!.sets[2]!.values);
});

test("fixing a set of a workout kept before the marks leaves the user's figures alone", () => {
  const kept = readWorkout(keptBeforePrefill.state);
  const sets = Object.fromEntries(keptSets.map((r) => [r.id, readSet(r.set)]));
  let state = { ...kept, sets };
  state = reduce(state, { type: "REST_ELAPSED" }, kept.restEndsAt!);
  const second = keptSets[1]!.id;
  state = reduce(state, { type: "SET_EDIT", setId: second, values: { kg: "60.000" } }, T0 + 1e6);

  expect(state.sets[second]!.kg).toBe("60.000");
  expect(state.blocks[0]!.members[0]!.sets[2]!.values).toMatchObject({ kg: "57.500", reps: 6 });
});

test("a planned set kept by this version is read as it is", () => {
  const current = createWorkout({ owner: fakeMe.id, sessionId: SESSION, planId: PLAN_ID, prepared: benchWorkout() });
  expect(readWorkout(current)).toEqual({ ...current });
});

// ---- Skipping one exercise of a superset (the adjust-today plan, Task 1)
//
// `kept/workout-before-member-skip.json` is a workout as the version before it kept it, in the
// middle: a bench set logged, a superset skipped (noted on the block, and as a change for the
// plan), and the curl after it on screen with its weight typed in.

test("a workout kept with a skipped superset opens with both members skipped", () => {
  const read = readWorkout(keptBeforeMemberSkip.state);
  expect(read.blocks.map((b) => b.members.map((m) => m.skipped))).toEqual([
    [null],
    ["user", "user"],
    [null],
  ]);
  for (const block of read.blocks) expect(block).not.toHaveProperty("skipped");
  expect(read.plannedChanges).toEqual([]);
  // Reading it again changes nothing.
  expect(readWorkout(read)).toEqual(read);
});

test("the same exercise is on screen after the update, with its figures, and the workout goes on", () => {
  const sets = { [keptSets[0]!.id]: { ...readSet(keptSets[0]!.set), itemId: "i-bench", stepKey: "i-bench:p1|both" } };
  const open = settleLoaded({ ...readWorkout(keptBeforeMemberSkip.state), sets });
  expect(currentStep(open)).toMatchObject({ slug: "curl", number: 1, values: { kg: "22.500" } });

  // One half comes back alone; the exercise on screen keeps its own figures.
  const back = reduce(open, { type: "UNSKIP_ITEM", itemId: "m-b" }, T0 + 1e6);
  expect(currentStep(back)).toMatchObject({ slug: "lateral_raise", number: 1 });
  expect(back.blocks[2]!.members[0]!.sets[0]!.values.kg).toBe("22.500");
});

test("a kept change that was not a skip stays; one left unlogged by the finish stays so", () => {
  const { state } = keptBeforeMemberSkip;
  const read = readWorkout({
    ...state,
    plannedChanges: [{ type: "skip", itemId: "g-1" }, { type: "add_set", itemId: "i-curl" }],
    blocks: state.blocks.map((b) => (b.skipped ? { ...b, skipped: "unlogged" } : b)),
  });
  expect(read.plannedChanges).toEqual([{ type: "add_set", itemId: "i-curl" }]);
  expect(read.blocks[1]!.members.map((m) => m.skipped)).toEqual(["unlogged", "unlogged"]);
});

// ---- Swapping to any exercise (the adjust-today plan, Task 4)
//
// `kept/workout-before-swap-any.json` is a workout as the version before it kept it: the curl was
// swapped for the hammer curl, a substitute, and is on screen. The plan's 20 kg were for the curl.

test("an old swap in progress opens with its exercise, and no weight of the planned one", () => {
  const sets = { [keptSets[0]!.id]: { ...readSet(keptSets[0]!.set), itemId: "i-bench", stepKey: "i-bench:p1|both" } };
  const opened = settleLoaded({ ...readWorkout(keptBeforeSwapAny.state), sets });
  expect(currentStep(opened)).toMatchObject({ slug: "hammer_curl", name: "Hammer curl", number: 1 });
  expect(currentStep(opened)!.values.kg).toBeNull();
  expect(opened.exercises).toEqual({});

  // It goes on: its next set follows the one logged, and swapping back gives the plan's sets.
  const typed = reduce(opened, { type: "ADJUST", field: "kg", value: "12.500" }, T0 + 1e6);
  const curl = listedExercise("curl", "Curl");
  const back = reduce(typed, { type: "SWAP", itemId: "i-curl", to: { exercise: curl, eachSide: false } }, T0 + 2e6);
  expect(currentStep(back)).toMatchObject({ slug: "curl", name: "Curl" });
  expect(back.plannedChanges).toEqual([]);
});

test("a new swap with a typed weight is the same after a reload", async () => {
  const start = reduce(
    createWorkout({ sessionId: "s-swap", planId: PLAN_ID, prepared: benchWorkout(), owner: fakeMe.id }),
    { type: "START" },
    T0,
  );
  // As heavy as the plan's own weight, 50 kg: it is still the one typed.
  const to = { exercise: listedExercise("machine_press", "Machine press"), eachSide: true, kg: "50.000" };
  const swapped = reduce(start, { type: "SWAP", itemId: "i-bench", to }, T0 + 1_000);
  await saveChange(null, swapped);
  expect(await loadSession("s-swap")).toEqual(swapped);
  expect(currentStep((await loadSession("s-swap"))!)!.values.kg).toBe("50.000");
});
