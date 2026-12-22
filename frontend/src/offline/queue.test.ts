import { fakeMe } from "../test/render";
import { benchWorkout } from "../test/workoutFixtures";
import { createWorkout, reduce, type WorkoutState } from "../features/workout/workoutMachine";
import { userDeleted } from "../test/deletes";
import { clearOfflineData, db, LEGACY_WORKOUT_PREFIX } from "./db";
import {
  counts,
  dropAllHealthData,
  forgetIfSent,
  isFinished,
  loadSession,
  pending,
  renameSession,
  renameSet,
  saveSession,
  saveSet,
  settleSession,
  settleSet,
} from "./queue";
import { OWNERS_GIVEN } from "./upgrade";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function oneSetLogged(): WorkoutState {
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  return reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
}

test("saveSet then pending returns it", async () => {
  const state = oneSetLogged();
  await saveSession(state); // a set goes by its workout
  await saveSet(state.sessionId, state.sets["set-1"]!);

  const waiting = await pending();
  expect(waiting.sets.map((r) => [r.id, r.sessionId, r.set.reps])).toEqual([["set-1", "s-1", 8]]);
  expect(waiting.sessions.map((r) => r.id)).toEqual(["s-1"]);
  expect(await counts()).toEqual({ pending: 2, failed: 0 });
});

test("a session is saved without its sets and read back with them", async () => {
  const state = oneSetLogged();
  await saveSession(state);
  await saveSet(state.sessionId, state.sets["set-1"]!);

  const stored = await (await db()).get("sessions", "s-1");
  expect(stored?.state).not.toHaveProperty("sets");
  expect(await loadSession("s-1")).toEqual(state);
});

test("the same version saved again stays synced; a newer one is pending", async () => {
  const state = oneSetLogged();
  const set = state.sets["set-1"]!;
  await saveSession(state);
  await saveSet("s-1", set);
  const store = await db();
  await store.put("sets", { ...(await store.get("sets", "set-1"))!, synced: 1 });

  await saveSet("s-1", set);
  expect((await pending()).sets).toEqual([]);

  const edited = reduce(state, { type: "SET_PAIN", setId: "set-1", value: 3 }, T0 + 40_000);
  await saveSet("s-1", edited.sets["set-1"]!);
  expect((await pending()).sets.map((r) => r.set.pain)).toEqual([3]);
});

test("withdrawn consent removes every pain score from this device", async () => {
  const state = reduce(oneSetLogged(), { type: "SET_PAIN", setId: "set-1", value: 5 }, T0 + 40_000);
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);

  await dropAllHealthData();
  expect((await loadSession("s-1"))?.sets["set-1"]?.pain).toBeNull();
});

test("forgetting a session drops its sets too", async () => {
  const state = oneSetLogged();
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);

  await userDeleted("s-1");
  expect(await loadSession("s-1")).toBeNull();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("a workout is let go of only once the server has all of it", async () => {
  const state = oneSetLogged();
  const set = state.sets["set-1"]!;
  const sent = { stamp: set.updatedAt, sessionId: "s-1" };
  await saveSession(state);
  await saveSet("s-1", set);

  await settleSet("set-1", sent, { failed: null, dropPain: false });
  await forgetIfSent("s-1"); // the workout itself still waits
  expect(await loadSession("s-1")).toEqual(state);

  await settleSession("s-1", state.sessionUpdatedAt, null);
  await settleSet("set-1", sent, { failed: "invalid", dropPain: false });
  await forgetIfSent("s-1"); // the server refused the set: only this phone has it
  expect(await loadSession("s-1")).toEqual(state);

  await settleSet("set-1", sent, { failed: null, dropPain: false });
  await forgetIfSent("s-1");
  expect(await loadSession("s-1")).toBeNull();
  expect(await (await db()).count("sets")).toBe(0);
});

test("clearing offline data empties every store and the old localStorage copies", async () => {
  const state = oneSetLogged();
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
  localStorage.setItem(`${LEGACY_WORKOUT_PREFIX}s-1`, "{}");
  localStorage.setItem("gt.sounds", "{}");

  await clearOfflineData();
  const store = await db();
  for (const name of ["prepared", "sessions", "sets"] as const) {
    expect(await store.count(name)).toBe(0);
  }
  expect(await store.getAllKeys("meta")).toEqual([OWNERS_GIVEN]); // or an update would do it again
  expect(localStorage.getItem(`${LEGACY_WORKOUT_PREFIX}s-1`)).toBeNull();
  // Not workout data: a device preference stays.
  expect(localStorage.getItem("gt.sounds")).toBe("{}");
});

test("an edit saved while the server's answer is being recorded stays pending", async () => {
  const state = oneSetLogged();
  const sent = state.sets["set-1"]!;
  await saveSession(state);
  await saveSet("s-1", sent);
  const edited = reduce(state, { type: "SET_NOTE", setId: "set-1", note: "late" }, T0 + 50_000);

  // Both start together: the answer for the old version must not overwrite the new one.
  await Promise.all([
    settleSet(
      "set-1",
      { stamp: sent.updatedAt, sessionId: "s-1" },
      { failed: null, dropPain: false },
    ),
    saveSet("s-1", edited.sets["set-1"]!),
  ]);

  const waiting = await pending();
  expect(waiting.sets.map((r) => r.set.note)).toEqual(["late"]);
});

test("a renamed id's pointer goes when its workout is forgotten", async () => {
  const state = oneSetLogged();
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
  await renameSet("set-1", "set-1b");

  await userDeleted("s-1");
  const keys = await (await db()).getAllKeys("meta");
  expect(keys.filter((k) => String(k).startsWith("renamed:"))).toEqual([]);
});

test("the rewarded set id is kept with the workout and follows a renamed set", async () => {
  let state = oneSetLogged();
  state = reduce(state, { type: "REWARD_SHOWN", setId: "set-1" }, T0 + 31_000);
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
  expect((await loadSession("s-1"))?.rewardedSetId).toBe("set-1");

  await renameSet("set-1", "set-1b");

  expect((await loadSession("s-1"))?.rewardedSetId).toBe("set-1b");
});

test("a finished workout is still finished under its renamed id", async () => {
  const state: WorkoutState = { ...oneSetLogged(), status: "finished" };
  await saveSession(state);
  expect(await isFinished("s-1")).toBe(true);

  await renameSession("s-1", "s-1b");

  expect(await isFinished("s-1")).toBe(true);
  expect(await isFinished("s-1b")).toBe(true);
});
