import { QueryClient } from "@tanstack/react-query";

import { setQueryClient } from "../../api/client";
import { cachedPrepared, db, LEGACY_WORKOUT_PREFIX } from "../../offline/db";
import { counts, loadSession, saveSession } from "../../offline/queue";
import { json, stubFetch } from "../../test/render";
import { benchWorkout } from "../../test/workoutFixtures";
import { createWorkout, reduce, type WorkoutState } from "./workoutMachine";
import {
  findResumable,
  loadWorkout,
  migrateLegacyWorkouts,
  preparedWorkout,
  saveChange,
  sessionWorkout,
  startWorkout,
} from "./workoutStore";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const SESSION = "00000000-0000-4000-8000-0000000000c1";

beforeEach(() => {
  setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

function begun(sessionId = SESSION): WorkoutState {
  const state = createWorkout({ sessionId, planId: "plan-1", prepared: benchWorkout() });
  return reduce(state, { type: "START" }, T0);
}

const offline = () => {
  throw new TypeError("Failed to fetch");
};

test("a resumed workout is this device's copy, with changes made during the session", async () => {
  const started = await startWorkout(SESSION, "plan-1", benchWorkout());
  const done = reduce(started, { type: "SET_DONE", setId: "set-1" }, Date.now());
  const added = reduce(done, { type: "ADD_SET", setKey: "extra" }, Date.now());
  await saveChange(started, done);
  await saveChange(done, added);
  stubFetch({}); // nothing may be fetched

  const resumed = await loadWorkout(SESSION);
  expect(resumed.blocks).toEqual(added.blocks);
  expect(Object.keys(resumed.sets)).toEqual(["set-1"]);
});

test("a workout can start offline from the copy Today prepared", async () => {
  stubFetch({ "POST /api/v1/workouts/prepare": () => json(benchWorkout()) });
  await preparedWorkout("plan-1", "w-a");
  expect(await cachedPrepared("plan-1", "w-a")).toEqual(benchWorkout());

  setQueryClient(new QueryClient());
  stubFetch({ "POST /api/v1/workouts/prepare": offline });
  expect(await preparedWorkout("plan-1", "w-a")).toEqual(benchWorkout());
  await expect(preparedWorkout("plan-1", "w-b")).rejects.toThrow();
});

test("a session's workout comes from this device's copy, else from the server", async () => {
  await startWorkout(SESSION, "plan-1", benchWorkout());
  stubFetch({}); // nothing may be fetched
  const { id, name } = benchWorkout().session_template.workout;
  expect(await sessionWorkout(SESSION)).toEqual({ id, name });

  const other = "00000000-0000-4000-8000-0000000000c2";
  stubFetch({
    [`GET /api/v1/sessions/${other}`]: () =>
      json({ id: other, workout_id: "w-c", workout_name: "Day C" }),
  });
  expect(await sessionWorkout(other)).toEqual({ id: "w-c", name: "Day C" });
});

test("workouts kept in localStorage by the previous version move to IndexedDB once", async () => {
  const state = reduce(begun(), { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  localStorage.setItem(LEGACY_WORKOUT_PREFIX + SESSION, JSON.stringify({ version: 1, state }));
  localStorage.setItem(LEGACY_WORKOUT_PREFIX + "broken", "{not json");

  await migrateLegacyWorkouts();

  expect(await loadSession(SESSION)).toEqual(state);
  expect(await counts()).toEqual({ pending: 2, failed: 0 });
  expect(localStorage.length).toBe(0);
});

describe("which unfinished workout Today offers to resume", () => {
  test("one the server never heard of, still waiting to sync", async () => {
    await saveChange(null, begun());
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () =>
        json({ error: { code: "session_not_found" } }, 404),
    });
    expect(await findResumable()).toBe(SESSION);
  });

  test("not one finished on another device, and the synced copy is forgotten", async () => {
    await saveSession(begun());
    await markAllSynced();
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () => json({ id: SESSION, status: "finished" }),
    });
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).toBeNull();
  });

  test("not one deleted on the server with nothing left to send", async () => {
    await saveSession(begun());
    await markAllSynced();
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () =>
        json({ error: { code: "session_not_found" } }, 404),
    });
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).toBeNull();
  });

  test("offline, the local one", async () => {
    await saveChange(null, begun());
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: offline });
    expect(await findResumable()).toBe(SESSION);
  });

  test("finished ones already synced are tidied away", async () => {
    const finished = reduce(begun(), { type: "FINISH" }, T0 + 60_000);
    await saveSession(finished);
    await markAllSynced();
    stubFetch({});
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).toBeNull();
  });
});

async function markAllSynced() {
  const store = await db();
  for (const record of await store.getAll("sessions")) {
    await store.put("sessions", { ...record, synced: 1 });
  }
  for (const record of await store.getAll("sets")) {
    await store.put("sets", { ...record, synced: 1 });
  }
}
