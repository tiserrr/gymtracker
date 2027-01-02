import { QueryClient } from "@tanstack/react-query";

import { getQueryClient, ME_KEY, setQueryClient } from "../../api/client";
import { allPrepared, cachedPrepared, clearOfflineData, db, rememberUser } from "../../offline/db";
import {
  counts,
  dropAllHealthData,
  forgetIfSent,
  inTurn,
  listWorkouts,
  loadSession,
  onQueueChange,
  pending,
  renameSession,
  renameSet,
  saveSession,
  settleSet,
} from "../../offline/queue";
import { syncer } from "../../offline/sync";
import { clearUnsaved, hold, isHeld, isUnsaved, saveEnded } from "../../offline/unsaved";
import { userDeleted } from "../../test/deletes";
import { setMeta } from "../../test/meta";
import { fakeMe, json, onItsWay, stubFetch } from "../../test/render";
import { serverHas } from "../../test/syncServer";
import {
  benchWorkout,
  exerciseItem,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  substitute,
  supersetWorkout,
  swapTo,
} from "../../test/workoutFixtures";
import type { Workout } from "../plan/ops";
import { performedSnapshot, planOps } from "./planOps";
import {
  createWorkout,
  currentStep,
  factsOf,
  type PreparedWorkout,
  reduce,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";
import {
  findResumable,
  loadWorkout,
  preparedWorkout,
  restoreSession,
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
  const state = createWorkout({ owner: fakeMe.id, sessionId, planId: "plan-1", prepared: benchWorkout() });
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

test("started with adjustments: they are there after a reload, and the time sent is the new one", async () => {
  const workout = supersetWorkout(2);
  workout.prediction = { total_s: 1200, by_item: { "g-1": 1200 }, by_section: {} };
  const started = await startWorkout(SESSION, "plan-1", workout, {
    off: ["m-a"],
    swaps: {},
    added: [],
  });
  expect(currentStep(started)!.itemId).toBe("m-b");
  const kept = await loadWorkout(SESSION);
  expect(kept.blocks[0]!.members.map((m) => m.skipped)).toEqual(["user", null]);
  expect(kept.prepared.prediction.total_s).toBe(600);
  expect(workout.prediction.total_s).toBe(1200); // Today's copy is as it was
});

test.each([
  ["offline", () => offline()],
  ["over the request limit", () => json({ error: { code: "rate_limited", detail: null } }, 429)],
])("a workout can start %s from the copy Today prepared", async (_, noAnswer) => {
  stubFetch({ "POST /api/v1/workouts/prepare": () => json(benchWorkout()) });
  await preparedWorkout("plan-1", "w-a");
  expect(await cachedPrepared("plan-1", "w-a")).toEqual(benchWorkout());

  setQueryClient(new QueryClient());
  stubFetch({ "POST /api/v1/workouts/prepare": noAnswer });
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

const detail = {
  id: SESSION,
  plan_id: "plan-1",
  workout_id: "w-a",
  snapshot: benchWorkout().session_template.workout,
  status: "finished",
  started_at: new Date(T0).toISOString(),
  ended_at: new Date(T0 + 60_000).toISOString(),
  client_updated_at: new Date(T0 + 60_000).toISOString(),
  sets: [],
};

test("a workout read from the server is kept as sent: nothing goes back", async () => {
  stubFetch({
    [`GET /api/v1/sessions/${SESSION}`]: () => json(detail),
    [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
  });
  const state = await loadWorkout(SESSION);
  await saveChange(null, state); // as the screen does when it opens
  expect((await loadSession(SESSION))!.status).toBe("finished");
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("a swapped workout opened here asks for the list of exercises; without signal the kept one", async () => {
  const snapshot = structuredClone(benchWorkout().session_template.workout);
  const item = snapshot.sections![0]!.items![0]!;
  if (item.type === "exercise") item.exercise = "sled_row";
  const answers = {
    [`GET /api/v1/sessions/${SESSION}`]: () => json({ ...detail, snapshot, status: "active", ended_at: null }),
    [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
  };
  const list = "GET /api/v1/workouts/exercises";
  const open = async () => (await loadWorkout(SESSION)).blocks[0]!.members[0]!.name;
  stubFetch({
    ...answers,
    [list]: () => json({ exercises: [listedExercise("sled_row", "My heavy sled row")], stacks: [] }),
  });
  expect(await open()).toBe("My heavy sled row");

  await (await db()).clear("sessions"); // opened again, as on a phone without this workout
  setQueryClient(new QueryClient());
  stubFetch({ ...answers, [list]: () => offline() });
  expect(await open()).toBe("My heavy sled row");
});

test("a workout on its way when the device is cleared is not kept", async () => {
  const late = onItsWay(detail);
  stubFetch({
    [`GET /api/v1/sessions/${SESSION}`]: late.answer,
    [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
  });
  const loading = loadWorkout(SESSION).catch(() => undefined);
  await late.asked;
  await clearOfflineData();
  late.arrive();
  await loading;
  expect(await loadSession(SESSION)).toBeNull();
});

test("a workout on its way when health consent is withdrawn is not kept with its pain score", async () => {
  const at = new Date(T0).toISOString();
  const set = {
    id: "set-1",
    item_id: "i-bench",
    section_id: "s-main",
    exercise_slug: "bench_press",
    set_index: 0,
    kind: "working",
    side: null,
    weight_kg: "60.000",
    reps: 10,
    duration_s: null,
    distance_m: null,
    pain: 6,
    note: null,
    rest_taken_s: null,
    started_at: at,
    completed_at: at,
    client_updated_at: at,
  };
  const late = onItsWay({ ...detail, sets: [set] });
  stubFetch({
    [`GET /api/v1/sessions/${SESSION}`]: late.answer,
    [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
  });
  const loading = loadWorkout(SESSION).catch(() => undefined);
  await late.asked;
  await dropAllHealthData();
  late.arrive();
  await loading;
  expect(await (await db()).getAll("sets")).toEqual([]);
});

test("a workout on its way when another tab signs someone else in is not kept for them", async () => {
  const late = onItsWay(detail);
  stubFetch({
    [`GET /api/v1/sessions/${SESSION}`]: late.answer,
    [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
  });
  const loading = loadWorkout(SESSION);
  await late.asked;
  await setMeta("me", { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" });
  late.arrive();

  await expect(loading).rejects.toThrow();
  expect(await (await db()).count("sessions")).toBe(0);
});

test("a workout prepared before health consent was withdrawn, and received after, is not kept", async () => {
  const late = onItsWay(benchWorkout()); // it may carry last time's pain
  stubFetch({ "POST /api/v1/workouts/prepare": late.answer });
  const preparing = preparedWorkout("plan-1", "w-a").catch(() => undefined);
  await late.asked;
  await dropAllHealthData();
  late.arrive();
  await preparing;
  expect(await cachedPrepared("plan-1", "w-a")).toBeNull();
});

test("a copy kept again from memory is as old as its answer, not the newest", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  try {
    const copy = (id: string) => {
      const workout = structuredClone(benchWorkout());
      workout.session_template.workout.id = id;
      return workout;
    };
    const order = async () =>
      (await allPrepared("plan-1")).map((w) => w.session_template.workout.id);
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(copy("w-a")) });
    await preparedWorkout("plan-1", "w-a");
    vi.setSystemTime(T0 + 20_000);
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(copy("w-b")) });
    await preparedWorkout("plan-1", "w-b");
    expect(await order()).toEqual(["w-a", "w-b"]);

    vi.setSystemTime(T0 + 40_000);
    stubFetch({}); // the first is still fresh in memory: nothing is asked
    await preparedWorkout("plan-1", "w-a");
    expect(await order()).toEqual(["w-a", "w-b"]);
  } finally {
    vi.useRealTimers();
  }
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

  test("not one finished on another device, though a change here still waits to be sent", async () => {
    const started = begun();
    await saveChange(null, started);
    await serverHas(started); // the server has it, active
    // A set added without signal; meanwhile a tablet finishes the workout.
    await saveChange(started, reduce(started, { type: "ADD_SET", setKey: "extra" }, T0 + 60_000));
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () => json({ id: SESSION, status: "finished" }),
    });
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).not.toBeNull(); // not sent yet, so not thrown away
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
    const logged = reduce(begun(), { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
    const finished = reduce(logged, { type: "FINISH" }, T0 + 60_000);
    await saveSession(finished);
    await markAllSynced();
    stubFetch({});
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).toBeNull();
  });

  test("one an older version left all done but active is finished and sent, not forgotten", async () => {
    let state = begun();
    for (const [i, id] of ["set-1", "set-2", "set-3"].entries()) {
      state = reduce(state, { type: "SET_DONE", setId: id }, T0 + (i + 1) * 60_000);
      state = reduce(state, { type: "REST_SKIP" }, T0 + (i + 1) * 60_000 + 30_000);
    }
    // The version before plan 2 stopped here: every set logged, waiting for Finish.
    const old = { ...state, status: "active" as const, endedAt: null, phase: "done" as const };
    await saveChange(null, old);
    await markAllSynced();
    stubFetch({});

    expect(await findResumable()).toBeNull();
    const kept = await loadSession(SESSION);
    expect(kept).toMatchObject({ status: "finished", endedAt: T0 + 3 * 60_000 });
    expect((await pending()).sessions.map((r) => r.state.status)).toEqual(["finished"]);
  });
});

const second = (state: WorkoutState) =>
  reduce(state, { type: "SET_DONE", setId: "set-2" }, T0 + 120_000);

/** A workout with one set, all of it on the server. */
async function sentWorkout(): Promise<WorkoutState> {
  let state = reduce(begun(), { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  state = reduce(state, { type: "REST_SKIP" }, T0 + 60_000);
  await saveChange(null, state);
  await markAllSynced();
  return state;
}

/** Runs `job` once, at the next change to the queue. */
function atNextChange(job: () => Promise<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const stop = onQueueChange(() => {
      stop();
      job().then(resolve, reject);
    });
  });
}

describe("a set logged while a workout is let go of", () => {
  test("while the server is slow to say it was finished elsewhere: kept, to be sent", async () => {
    const state = await sentWorkout();
    const late = onItsWay({ id: SESSION, status: "finished" });
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: late.answer });

    const finding = findResumable();
    await late.asked;
    await saveChange(state, second(state));
    late.arrive();

    expect(await finding).toBeNull(); // it is still done elsewhere: not offered
    expect(Object.keys((await loadSession(SESSION))?.sets ?? {})).toEqual(["set-1", "set-2"]);
    expect((await pending()).sets.map((r) => r.id)).toEqual(["set-2"]);
  });

  test("a finished workout fixed while the one before it is let go of: kept", async () => {
    const finish = async (sessionId: string, setId: string) => {
      const logged = reduce(begun(sessionId), { type: "SET_DONE", setId }, T0 + 30_000);
      const finished = reduce(logged, { type: "FINISH" }, T0 + 60_000);
      await saveChange(null, finished);
      return finished;
    };
    await finish("s-1", "set-1");
    const fixed = await finish("s-2", "set-2");
    await markAllSynced();
    stubFetch({});
    const note = { type: "SET_NOTE", setId: "set-2", note: "Belt" } as const;

    // Letting go of the first is the next change; the second was read as sent before it.
    const fixing = atNextChange(() => saveChange(fixed, reduce(fixed, note, T0 + 90_000)));
    await findResumable();
    await fixing;

    expect(await loadSession("s-1")).toBeNull();
    expect((await loadSession("s-2"))?.sets["set-2"]?.note).toBe("Belt");
    expect((await pending()).sets.map((r) => r.id)).toEqual(["set-2"]);
  });

  test("just after it: the set is stored with its workout and the sets before it", async () => {
    const state = await sentWorkout();
    await Promise.all([forgetIfSent(SESSION), saveChange(state, second(state))]);

    expect(Object.keys((await loadSession(SESSION))?.sets ?? {})).toEqual(["set-1", "set-2"]);
    expect((await pending()).sets.map((r) => r.id)).toContain("set-2");
  });
});

describe("a workout let go of while its screen is open", () => {
  /** Finished on a tablet, with nothing unsent here: Today lets go of it. */
  async function letGo() {
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () => json({ id: SESSION, status: "finished" }),
    });
    expect(await findResumable()).toBeNull();
    expect(await loadSession(SESSION)).toBeNull();
  }

  test("the next set brings back every set, so a reload shows none as still to do", async () => {
    const state = await sentWorkout();
    await letGo();
    const after = second(state);
    await saveChange(state, after);

    expect((await loadWorkout(SESSION)).sets).toEqual(after.sets);
  });

  test("a weight changed alone brings them back too", async () => {
    const state = await sentWorkout();
    await letGo();
    await saveChange(state, reduce(state, { type: "ADJUST", field: "reps", value: 3 }, T0 + 90_000));

    expect((await loadWorkout(SESSION)).sets).toEqual(state.sets);
  });

  test("a set given a new id by the sync comes back under that id, not as a second one", async () => {
    const state = await sentWorkout();
    await renameSet("set-1", "set-1b"); // the screen still says "set-1"
    await markAllSynced();
    await letGo();
    await saveChange(state, second(state));

    expect(Object.keys((await loadWorkout(SESSION)).sets).sort()).toEqual(["set-1b", "set-2"]);
  });

  test("once the user deleted it, a late save does not bring it back", async () => {
    const state = await sentWorkout();
    await userDeleted(SESSION);
    await forgetIfSent(SESSION); // Today had listed it before, and tidies up after
    await expect(saveChange(state, second(state))).rejects.toThrow(); // and it is not called saved

    expect(isUnsaved(SESSION)).toBe(true); // the workout says so; no other screen has to
    expect(syncer.status().unsaved).toBe(false);
    expect(await loadSession(SESSION)).toBeNull();
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
  });

  test("nor under the id it had before the sync gave it a new one", async () => {
    const state = await sentWorkout();
    await renameSession(SESSION, "s-new");
    await userDeleted("s-new");
    await expect(saveChange(state, second(state))).rejects.toThrow(); // it still says SESSION

    expect(await (await db()).count("sessions")).toBe(0);
    expect(await (await db()).count("sets")).toBe(0);
  });

  test("once the device was cleared, the sets before do not come back", async () => {
    const state = await sentWorkout();
    await clearOfflineData();
    await rememberUser(fakeMe); // signed in again
    await saveChange(state, second(state));

    expect(await (await db()).getAllKeys("sets")).toEqual(["set-2"]);
  });
});

describe("a workout deleted here that another device created again", () => {
  /** As GET /sessions/{id} has it: these sets of the bench press logged. */
  const onServer = (state: WorkoutState, count: number) => ({
    ...detail,
    status: "active",
    ended_at: null,
    client_updated_at: new Date(state.sessionUpdatedAt).toISOString(),
    sets: Array.from({ length: count }, (_, i) => ({
      id: `set-${i + 1}`,
      session_id: SESSION,
      item_id: "i-bench",
      section_id: "s-main",
      exercise_slug: "bench_press",
      set_index: i,
      kind: "working",
      side: null,
      weight_kg: "52.500",
      reps: 8,
      duration_s: null,
      distance_m: null,
      pain: null,
      note: null,
      rest_taken_s: 60,
      started_at: new Date(T0 + (i + 1) * 60_000).toISOString(),
      completed_at: new Date(T0 + (i + 1) * 60_000).toISOString(),
      deleted: false,
      client_updated_at: new Date(T0 + (i + 1) * 60_000).toISOString(),
    })),
  });

  test("resumed here, the next set is saved and waits to be sent", async () => {
    const state = await sentWorkout();
    await userDeleted(SESSION);
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () => json(onServer(state, 1)),
      [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
    });

    const opened = await loadWorkout(SESSION);
    await saveChange(null, opened); // as the screen does when it opens
    await saveChange(opened, second(opened));

    expect(Object.keys((await loadSession(SESSION))!.sets)).toEqual(["set-1", "set-2"]);
    expect((await pending()).sets.map((r) => r.id)).toContain("set-2");
  });

  test("also when it opens as finished, which the server does not have yet", async () => {
    const state = await sentWorkout();
    await userDeleted(SESSION);
    await saveChange(state, second(state)).catch(() => undefined); // refused: it was deleted
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: () => json(onServer(state, 3)), // every set of the plan
      [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
    });

    const opened = await loadWorkout(SESSION);
    expect(opened.status).toBe("finished");
    await saveChange(null, opened);

    expect((await loadSession(SESSION))?.sets).toEqual(opened.sets);
  });

  test("an answer asked for before the delete does not bring it back", async () => {
    const state = await sentWorkout();
    const store = await db();
    await store.clear("sessions"); // it is only on the server, and on its way here
    await store.clear("sets");
    const late = onItsWay(onServer(state, 1));
    stubFetch({
      [`GET /api/v1/sessions/${SESSION}`]: late.answer,
      [`GET /api/v1/sessions/${SESSION}/prepared`]: () => json(benchWorkout()),
    });
    const loading = loadWorkout(SESSION).catch(() => null);
    await late.asked;
    await userDeleted(SESSION);
    late.arrive();
    await loading;

    expect(await loadSession(SESSION)).toBeNull();
    await expect(saveChange(state, second(state))).rejects.toThrow();
  });
});

describe("a save is whole or not at all", () => {
  afterEach(() => vi.restoreAllMocks());

  /** A job the saves asked for from now on wait behind; `go` ends it. */
  function busyTurn() {
    let go!: () => void;
    void inTurn(() => new Promise<void>((resolve) => (go = resolve)));
    return () => go();
  }

  const storageFull = () =>
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

  test("the workout and its set are stored at once", async () => {
    const state = await sentWorkout();
    const stored = atNextChange(async () => {
      expect(await (await db()).getAllKeys("sets")).toEqual(["set-1", "set-2"]);
    });
    await saveChange(state, second(state));
    await stored;
  });

  test("the device cleared during a save: nothing of it stays", async () => {
    const state = await sentWorkout();
    const clearing = atNextChange(() => clearOfflineData());
    await saveChange(state, second(state)).catch(() => undefined);
    await clearing;

    expect(await (await db()).count("sessions")).toBe(0);
    expect(await (await db()).count("sets")).toBe(0);
  });

  test("the device cleared while a save waits its turn: it is refused", async () => {
    const state = await sentWorkout();
    await vi.waitFor(() => expect(syncer.status().unsaved).toBe(false));
    const go = busyTurn();
    await Promise.resolve();
    const saving = saveChange(state, second(state));
    await clearOfflineData();
    await rememberUser(fakeMe); // also if they sign in again before its turn
    go();

    await expect(saving).rejects.toThrow();
    expect(await (await db()).count("sessions")).toBe(0);
    expect(await (await db()).count("sets")).toBe(0);
  });

  test("health consent withdrawn while a save waits its turn: the set is saved", async () => {
    const state = await sentWorkout();
    const go = busyTurn();
    await Promise.resolve();
    const saving = saveChange(state, second(state));
    const withdrawing = dropAllHealthData();
    go();
    await Promise.all([saving, withdrawing]);

    expect(Object.keys((await loadSession(SESSION))!.sets)).toEqual(["set-1", "set-2"]);
  });

  test("health consent withdrawn while a save waits its turn: it writes no pain back", async () => {
    const state = await sentWorkout();
    const go = busyTurn();
    await Promise.resolve();
    const next = second(state);
    const hurt = reduce(next, { type: "SET_PAIN", setId: "set-2", value: 5 }, T0 + 125_000);
    const saving = saveChange(state, hurt);
    const withdrawing = dropAllHealthData();
    go();
    await Promise.all([saving, withdrawing]);

    expect((await loadSession(SESSION))!.sets["set-2"]!.pain).toBeNull();
  });

  test("the server dropped the pain of a set: saving the screen again does not bring it back", async () => {
    const state = await sentWorkout();
    const hurt = reduce(state, { type: "SET_PAIN", setId: "set-1", value: 5 }, T0 + 60_000);
    await saveChange(state, hurt);
    const stamp = hurt.sets["set-1"]!.updatedAt;
    const answer = { failed: null, dropPain: true }; // consent withdrawn on another device
    await settleSet("set-1", { stamp, sessionId: SESSION }, answer);
    await saveChange(null, hurt); // Done, on a screen that still shows it

    expect((await loadSession(SESSION))!.sets["set-1"]!.pain).toBeNull();
    expect((await pending()).sets).toEqual([]);
  });

  test("a failed save stays unsaved while another workout is saved, until its own is", async () => {
    const state = await sentWorkout();
    const next = second(state);
    const full = storageFull();
    await saveChange(state, next).catch(() => undefined);
    full.mockRestore();

    await saveChange(null, begun("s-other"));
    expect(syncer.status().unsaved).toBe(true);
    await saveChange(next, reduce(next, { type: "REST_ADD_30" }, T0 + 130_000));
    expect(syncer.status().unsaved).toBe(false);
  });

  test("someone else signs in while a save waits: nothing is unsaved for them", async () => {
    await rememberUser(fakeMe);
    const go = busyTurn();
    await Promise.resolve();
    const saving = saveChange(null, begun()).catch(() => undefined);
    await rememberUser({ ...fakeMe, id: "00000000-0000-4000-8000-000000000002" });
    go();
    await saving;

    expect(syncer.status().unsaved).toBe(false);
    expect(await (await db()).count("sessions")).toBe(0);
  });

  test("a save that failed before the device was cleared does not come back after it", async () => {
    const state = await sentWorkout();
    const next = second(state);
    const full = storageFull();
    await saveChange(state, next).catch(() => undefined);
    full.mockRestore();
    await clearOfflineData();
    await rememberUser(fakeMe); // signed in again
    await saveChange(next, reduce(next, { type: "REST_ADD_30" }, T0 + 130_000));

    expect(await (await db()).count("sets")).toBe(0);
  });

  test("a set that cannot be stored leaves the workout as it was, and goes with the next save", async () => {
    const state = await sentWorkout();
    const before = await loadSession(SESSION);
    const skipped = reduce(state, { type: "SKIP_ITEM", itemId: "i-none" }, T0 + 90_000);
    const logged = reduce(skipped, { type: "ADD_SET", setKey: "extra" }, T0 + 100_000);
    const failing = second(logged);
    const put = IDBObjectStore.prototype.put;
    const full = vi.spyOn(IDBObjectStore.prototype, "put");
    full.mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === "sets") throw new DOMException("full", "QuotaExceededError");
      return put.apply(this, args);
    });

    await expect(saveChange(state, failing)).rejects.toThrow("full");
    expect(await loadSession(SESSION)).toEqual(before);
    expect(syncer.status().unsaved).toBe(true);

    full.mockRestore();
    // Not one of its own changes, but saying "saved" now would hide that the set is missing.
    await saveChange(failing, reduce(failing, { type: "REST_ADD_30" }, T0 + 130_000));
    expect(Object.keys((await loadSession(SESSION))!.sets)).toEqual(["set-1", "set-2"]);
    expect(syncer.status().unsaved).toBe(false);
  });
});

describe("a change this phone could not store is held until it can", () => {
  const PAUSE_MS = 5_000;
  const noPlan = {
    plan_id: null,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function storageFull() {
    return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  }
  /** The pause passes, and whatever was asked for then has ended. */
  async function pause() {
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    await inTurn(async () => undefined);
    await vi.advanceTimersByTimeAsync(0);
  }
  /** One set stored; the save of the next one has failed. */
  async function heldSet() {
    const state = await sentWorkout();
    const next = second(state);
    const full = storageFull();
    await expect(saveChange(state, next)).rejects.toThrow("full");
    return { state, next, full };
  }
  const storedSets = async () => Object.keys((await loadSession(SESSION))?.sets ?? {}).sort();

  test("it is tried again after a pause, again while that fails, and not once it is saved", async () => {
    const { next, full } = await heldSet();
    const tries = () => full.mock.calls.length;
    const first = tries();
    await inTurn(async () => undefined);
    expect(tries()).toBe(first); // not at once

    await pause();
    expect(tries()).toBe(first + 1);
    await pause();
    expect(tries()).toBe(first + 2);
    expect(syncer.status().unsaved).toBe(true);

    full.mockRestore();
    await pause();
    expect(await loadSession(SESSION)).toEqual(next);
    expect((await pending()).sets.map((r) => r.id)).toContain("set-2");
    expect(syncer.status().unsaved).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a try writes the newest state, and leaves it to a newer save that waits", async () => {
    const { next, full } = await heldSet();
    full.mockRestore();
    let go!: () => void;
    void inTurn(() => new Promise<void>((resolve) => (go = resolve)));
    await vi.advanceTimersByTimeAsync(PAUSE_MS); // the try waits its turn
    const longer = reduce(next, { type: "REST_ADD_30" }, T0 + 130_000);
    const saving = saveChange(next, longer);
    const written: unknown[] = [];
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (this.name === "sessions") {
        written.push((args[0] as { state: WorkoutState }).state.restEndsAt);
      }
      return put.apply(this, args);
    });
    go();
    await saving;
    await pause();

    expect(written).toEqual([longer.restEndsAt]);
    expect(await loadSession(SESSION)).toEqual(longer);
  });

  test("opening the workout, its name and Resume come from what is held", async () => {
    const { next } = await heldSet();
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: offline });

    expect(await loadWorkout(SESSION)).toEqual(next);
    expect(await sessionWorkout(SESSION)).toMatchObject({ id: "w-a" });
    // Also with Today kept, which is written again first: that fails too, and nothing else does.
    await vi.advanceTimersByTimeAsync(0);
    vi.restoreAllMocks();
    await setMeta("today", { date: "2026-12-07", today: noPlan, finished: {} });
    const full = storageFull();
    expect(await findResumable()).toBe(SESSION);
    expect(full).toHaveBeenCalled();
  });

  test("also under the id the sync gave it meanwhile", async () => {
    const { next } = await heldSet();
    vi.restoreAllMocks();
    await renameSession(SESSION, "s-new");
    stubFetch({ "GET /api/v1/sessions/s-new": offline });

    expect(await findResumable()).toBe("s-new");
    expect(await loadWorkout("s-new")).toEqual(next);
  });

  test("the server saying it was finished elsewhere takes nothing of it away", async () => {
    const { next, full } = await heldSet();
    full.mockRestore();
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: () => json(detail) });

    expect(await findResumable()).toBeNull(); // as for any change still to send
    expect(await loadSession(SESSION)).not.toBeNull();
    expect(await loadWorkout(SESSION)).toEqual(next);
    await pause();
    expect(await storedSets()).toEqual(["set-1", "set-2"]);
  });

  test("a finish that is held is not offered to resume, and a reopened one is", async () => {
    const state = await sentWorkout();
    const finished = reduce(state, { type: "FINISH" }, T0 + 90_000);
    const full = storageFull();
    await saveChange(state, finished).catch(() => undefined);
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: () => json({ ...detail, status: "active" }) });
    expect(await findResumable()).toBeNull();
    expect((await loadWorkout(SESSION)).status).toBe("finished");

    full.mockRestore();
    await pause();
    await markAllSynced();
    const reopened = reduce(finished, { type: "ADD_SET", setKey: "extra" }, T0 + 100_000);
    storageFull();
    await saveChange(finished, reopened).catch(() => undefined);
    stubFetch({ [`GET /api/v1/sessions/${SESSION}`]: () => json(detail) });
    expect(reopened.status).toBe("active");
    expect(await findResumable()).toBe(SESSION);
  });

  test("reopening failed, and a change after it too: the try stores it as reopened", async () => {
    const state = await sentWorkout();
    const finished = reduce(state, { type: "FINISH" }, T0 + 90_000);
    await saveChange(state, finished);
    await markAllSynced();
    const full = storageFull();
    const reopened = reduce(finished, { type: "ADD_SET", setKey: "extra" }, T0 + 100_000);
    await saveChange(finished, reopened).catch(() => undefined);
    const adjust = { type: "ADJUST", field: "reps", value: 3 } as const;
    await saveChange(reopened, reduce(reopened, adjust, T0 + 110_000)).catch(() => undefined);
    full.mockRestore();
    await pause();

    expect(await listWorkouts()).toMatchObject([{ is: "reopened" }]);
  });

  test("the storage cannot even be read: the workout opens from what is held", async () => {
    getQueryClient().setQueryData(ME_KEY, fakeMe);
    const { next } = await heldSet();
    vi.spyOn(await db(), "transaction").mockImplementation(() => {
      throw new Error("closed");
    });
    vi.spyOn(await db(), "get").mockRejectedValue(new Error("closed"));
    expect(await loadWorkout(SESSION)).toEqual(next);
  });

  test("dropped while its save was under way, held again since: that save ending leaves it", async () => {
    const { state, next, full } = await heldSet();
    full.mockRestore();
    const old = hold(state, next);
    clearUnsaved(SESSION);
    const newer = hold(state, next);
    saveEnded(old, null);
    expect(isHeld(newer)).toBe(true);
    clearUnsaved(SESSION);
  });

  test("deleted by the user meanwhile: no try brings it back, and nothing is unsaved", async () => {
    const { full } = await heldSet();
    full.mockRestore();
    await inTurn(() => userDeleted(SESSION)); // say, in another tab
    await pause();
    await pause();

    expect(await (await db()).count("sessions")).toBe(0);
    expect(await (await db()).count("sets")).toBe(0);
    expect(syncer.status().unsaved).toBe(false);
    expect(await findResumable()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("the device emptied, also while a try waits its turn: it is never written", async () => {
    const { full } = await heldSet();
    full.mockRestore();
    let go!: () => void;
    void inTurn(() => new Promise<void>((resolve) => (go = resolve)));
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    await clearOfflineData();
    go();
    await pause();

    expect(await (await db()).count("sessions")).toBe(0);
    expect(syncer.status().unsaved).toBe(false);
    stubFetch({});
    await expect(loadWorkout(SESSION)).rejects.toThrow();
  });

  test("someone else signed in from another tab: it is not stored for them, nor shown", async () => {
    await rememberUser(fakeMe);
    getQueryClient().setQueryData(ME_KEY, fakeMe);
    const { full } = await heldSet();
    full.mockRestore();
    const next = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" };
    // What the other tab did to the storage both share; this one still holds the change.
    const store = await db();
    await Promise.all([store.clear("sessions"), store.clear("sets"), store.clear("meta")]);
    await pause();
    expect(await store.count("sessions")).toBe(0); // signed out: whose it would be is not known
    await store.put("meta", next, "me");
    getQueryClient().setQueryData(ME_KEY, next);
    stubFetch({});
    await expect(loadWorkout(SESSION)).rejects.toThrow();
    expect(await findResumable()).toBeNull();
    await pause();

    expect(await store.count("sessions")).toBe(0);
    expect(await store.count("sets")).toBe(0);
    expect(syncer.status().unsaved).toBe(false);
  });

  test("health consent withdrawn: its pain scores go too", async () => {
    const state = await sentWorkout();
    const hurt = second(state);
    hurt.sets["set-2"] = { ...hurt.sets["set-2"]!, pain: 4 };
    const full = storageFull();
    await saveChange(state, hurt).catch(() => undefined);
    full.mockRestore();
    await dropAllHealthData();
    await pause();

    expect((await loadSession(SESSION))!.sets["set-2"]!.pain).toBeNull();
  });

  test("a workout that could not start is not held: the user saw that it failed", async () => {
    const full = storageFull();
    await expect(startWorkout(SESSION, "plan-1", benchWorkout())).rejects.toThrow("full");
    full.mockRestore();
    await pause();

    expect(await (await db()).count("sessions")).toBe(0);
    expect(syncer.status().unsaved).toBe(false);
  });
});

describe("a finished workout still to send, while Today lets go of those before it", () => {
  /**
   * Two finished and sent, then one finished and unsent. `job` is asked for as the first is let
   * go of, so it is done before the second is, and before the unsent one's turn comes.
   */
  async function during(job: (unsent: WorkoutState) => Promise<unknown>) {
    const finish = (sessionId: string, setId: string) =>
      reduce(
        reduce(begun(sessionId), { type: "SET_DONE", setId }, T0 + 30_000),
        { type: "FINISH" },
        T0 + 60_000,
      );
    await saveChange(null, finish("s-1", "set-1"));
    await saveChange(null, finish("s-2", "set-2"));
    await markAllSynced();
    const unsent = finish("s-3", "set-3");
    await saveChange(null, unsent);
    stubFetch({ "GET /api/v1/sessions/s-3": offline });
    const done = atNextChange(() => job(unsent));
    await findResumable();
    await done;
  }

  test("reopened: it stays reopened, with the set added", async () => {
    let reopened!: WorkoutState;
    await during((unsent) => {
      reopened = reduce(unsent, { type: "ADD_SET", setKey: "extra" }, T0 + 90_000);
      return saveChange(unsent, reopened);
    });
    expect(reopened.status).toBe("active");
    expect(await loadSession("s-3")).toEqual(reopened);
  });

  test("deleted by the user: it does not come back", async () => {
    await during(() => userDeleted("s-3"));
    expect(await loadSession("s-3")).toBeNull();
  });

  test("the device cleared: it does not come back", async () => {
    await during(() => clearOfflineData());
    expect(await (await db()).count("sessions")).toBe(0);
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

describe("a workout read back from the server", () => {
  const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
  const serverSet = (index: number, minutes: number) => ({
    id: `00000000-0000-4000-8000-0000000000e${index}`,
    session_id: SESSION,
    item_id: "i-bench",
    section_id: "s-main",
    exercise_slug: "bench_press",
    set_index: index,
    kind: "working",
    side: null,
    weight_kg: "52.500",
    reps: 8,
    duration_s: null,
    distance_m: null,
    pain: null,
    note: null,
    rest_taken_s: 60,
    started_at: at(minutes - 1),
    completed_at: at(minutes),
    deleted: false,
    client_updated_at: at(minutes),
  });
  const detail = (status: string, sets: ReturnType<typeof serverSet>[]) => ({
    id: SESSION,
    plan_id: "plan-1",
    plan_revision_id: null,
    workout_id: "w-a",
    workout_name: "Day A",
    snapshot: { ...benchWorkout().session_template.workout },
    status,
    started_at: at(0),
    ended_at: null,
    predicted_s: 1800,
    client_updated_at: at(10),
    server_updated_at: at(10),
    logged_by: null,
    times_known: true,
    sets,
  });

  test("an active one with every set logged is finished at its last set", () => {
    const sets = [serverSet(0, 2), serverSet(1, 5), serverSet(2, 8)];
    const state = restoreSession(detail("active", sets), benchWorkout());

    expect(state).toMatchObject({ status: "finished", phase: "done", endedAt: T0 + 8 * 60_000 });
    expect(Object.values(state.sets).map((s) => s.removed)).toEqual([false, false, false]);
  });

  test("the time it was started with stays: Adjust today may have made it shorter", () => {
    const shorter = { ...detail("active", []), predicted_s: 1234 };
    expect(restoreSession(shorter, benchWorkout()).prepared.prediction.total_s).toBe(1234);
  });

  test("an active one with sets to go goes on", () => {
    const state = restoreSession(detail("active", [serverSet(0, 2)]), benchWorkout());
    expect(state).toMatchObject({ status: "active", phase: "lift" });
    expect(state.cursor?.setIndex).toBe(1);
  });

  /** Read back on another device, after `events` on the phone that did the workout. */
  function elsewhere(prepared: PreparedWorkout, ...events: WorkoutEvent[]) {
    const start = createWorkout({ sessionId: SESSION, planId: "plan-1", prepared });
    const there = events.reduce((state, event) => reduce(state, event, T0), start);
    const sent = { ...detail("active", []), snapshot: { ...performedSnapshot(there) } };
    return { there, here: restoreSession(sent, prepared) };
  }

  test("swapped, with a set added and one taken away: the same sets are to do", () => {
    const added = { type: "ADD_SET", setKey: "00000000-0000-4000-8000-0000000000aa" } as const;
    const workout = benchWorkout({ substitutes: [substitute("dumbbell_bench", "Dumbbell bench")] });
    const swap = swapTo("i-bench", "dumbbell_bench", workout);
    const longer = elsewhere(workout, swap, added);
    expect(longer.here.blocks).toEqual(longer.there.blocks);
    expect(planOps(longer.here).ops).toEqual(planOps(longer.there).ops);

    const shorter = elsewhere(workout, { type: "REMOVE_SET" });
    expect(shorter.here.blocks).toEqual(shorter.there.blocks);
    expect(planOps(shorter.here).ops).toEqual(planOps(shorter.there).ops);
  });

  test("swapped after a set was logged: that set stays, the rest go on with the swap", () => {
    const workout = benchWorkout({ substitutes: [substitute("dumbbell_bench", "Dumbbell bench")] });
    const swapped = createWorkout({ sessionId: SESSION, planId: "plan-1", prepared: workout });
    const swap = swapTo("i-bench", "dumbbell_bench", workout);
    const snapshot = { ...performedSnapshot(reduce(swapped, swap, T0)) };
    const state = restoreSession({ ...detail("active", [serverSet(0, 2)]), snapshot }, workout);
    expect(currentStep(state)).toMatchObject({ slug: "dumbbell_bench", number: 2 });
    expect(Object.values(state.sets)[0]!.slug).toBe("bench_press");
  });

  // ---- Any exercise, one side at a time or not, and added ones (Review Focus 3)

  const ROW = listedExercise("dumbbell_row", "Dumbbell row", { is_unilateral: true });
  const PRESS = listedExercise("machine_press", "Machine press");
  const PLANK = listedExercise("plank", "Plank", { measure: "time" });
  const LIST = [ROW, PRESS, PLANK];
  const NEW = "00000000-0000-4000-8000-0000000000bb";
  const swap = (itemId: string, exercise: typeof ROW, eachSide: boolean, kg?: string) =>
    ({ type: "SWAP", itemId, to: { exercise, eachSide, kg } }) as const;
  const choice = { exercise: ROW, eachSide: true, kg: "20.000" };
  const add: WorkoutEvent = {
    type: "ADJUST_TODAY",
    adjustments: { off: [], swaps: {}, added: [{ itemId: NEW, choice, sets: 3 }] },
  };
  const DONE = "log";

  /** Done on one phone (`DONE`: the next set, without its rest) and read back on another. */
  function movedOver(
    prepared: PreparedWorkout,
    steps: (WorkoutEvent | typeof DONE)[],
    list = LIST,
    from?: Workout,
  ) {
    let now = T0;
    let there = createWorkout({ sessionId: SESSION, planId: "plan-1", prepared });
    const send = (event: WorkoutEvent) => (there = reduce(there, event, (now += 1_000)));
    send({ type: "START" });
    steps.forEach((step, i) => {
      if (step !== DONE) return send(step);
      send({ type: "SET_DONE", setId: `00000000-0000-4000-8000-0000000001${10 + i}` });
      if (there.phase === "rest") send({ type: "REST_SKIP" });
    });
    const snapshot = { ...(from ?? performedSnapshot(there)) };
    const sent = Object.values(there.sets).map((set) => ({ ...set, stepKey: null }));
    const here = restoreSession({ ...detail("active", []), snapshot }, prepared, undefined, sent, list);
    return { there, here };
  }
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
  /** What is still to do, and what is logged at which step. */
  const toDo = (state: WorkoutState) => ({
    cursor: state.cursor,
    step: currentStep(state),
    steps: Object.values(state.sets).map((set) => set.stepKey),
  });

  test("opened on another device: swapped and added exercises have their names, sides and sets", () => {
    const { there, here } = movedOver(benchWorkout(), [swap("i-bench", ROW, true, "22.500"), add]);
    expect(here.blocks).toEqual(there.blocks);
    expect(here.exercises).toEqual(there.exercises);
    expect(here.plannedChanges).toEqual(there.plannedChanges);
    expect(planOps(here)).toEqual(planOps(there));
  });

  test("a round done with both arms before a swap to one arm is not asked for again", () => {
    const steps = [DONE, DONE, swap("m-a", ROW, true)] as const;
    const { there, here } = movedOver(supersetWorkout(), [...steps]);
    expect(toDo(here)).toEqual(toDo(there));
    expect(currentStep(here)).toMatchObject({ slug: "dumbbell_row", number: 2, side: "right" });
  });

  test("right x4, left x3 swapped after three rights: no logged set is asked for again", () => {
    const { there, here } = movedOver(uneven(), [DONE, DONE, DONE, swap("i-raise", PRESS, false)]);
    expect(toDo(here)).toEqual(toDo(there));
    expect(currentStep(here)).toMatchObject({ slug: "machine_press", number: 4, side: null });
  });

  test("one side logged, then swapped: its other side is not asked for", () => {
    const each = [1, 2].map((i) => repsSet(`p${i}`, 60, { side: "each" }));
    const curls = prepared([exerciseItem("i-a", "curl", each)], [preparedItem("i-a", "curl", "Curl")]);
    const { there, here } = movedOver(curls, [DONE, swap("i-a", PRESS, false)]);
    expect(toDo(here)).toEqual(toDo(there));
    expect(currentStep(here)).toMatchObject({ number: 2 });
  });

  test("swapped before the first set, opened on another device: the warm-ups have no weight", () => {
    const warm = benchWorkout({ warmups: [{ kg: "20.000", reps: 10 }] });
    const { there, here } = movedOver(warm, [swap("i-bench", ROW, true)]);
    expect(here.blocks).toEqual(there.blocks);
    expect(currentStep(here)).toMatchObject({ kind: "warmup", typeWeight: true, values: { kg: null } });
    // And are gone for an exercise in time, but for one logged.
    const timed = movedOver(warm, [swap("i-bench", PLANK, false)]);
    expect(currentStep(timed.here)).toMatchObject({ kind: "working", slug: "plank" });
    const after = movedOver(warm, [DONE, swap("i-bench", PLANK, false)]);
    expect(toDo(after.here)).toEqual(toDo(after.there));
  });

  test("an added exercise opened on another device goes on from its first set", () => {
    const { there, here } = movedOver(benchWorkout(), [add, DONE, DONE, DONE, DONE]);
    expect(toDo(here)).toEqual(toDo(there));
    expect(currentStep(here)).toMatchObject({ slug: "dumbbell_row", number: 1, side: "left" });
  });

  test("an added exercise survives two round trips: equal snapshots, every id at most 64 characters", () => {
    const more: WorkoutEvent = { type: "ADD_SET", setKey: "00000000-0000-4000-8000-0000000000cc", blockId: NEW };
    const { there, here } = movedOver(benchWorkout(), [add, more]);
    const first = performedSnapshot(there);
    expect(performedSnapshot(here)).toEqual(first);
    const again = movedOver(benchWorkout(), [], LIST, performedSnapshot(here)).here;
    expect(performedSnapshot(again)).toEqual(first);
    const ids = JSON.stringify(first).match(/"id":"([^"]*)"/g)!;
    for (const id of ids) expect(id.length - 7).toBeLessThanOrEqual(64);
  });

  test("a workout swapped by the version before opens without the planned lift's weight", () => {
    // It sent the plan's sets as they were, with only the exercise changed.
    const old = structuredClone(benchWorkout().session_template.workout);
    const item = old.sections![0]!.items![0]!;
    if (item.type === "exercise") item.exercise = "machine_press";
    const { here } = movedOver(benchWorkout(), [], LIST, old as Workout);
    expect(currentStep(here)).toMatchObject({
      slug: "machine_press",
      values: { kg: null, reps: 8 },
      name: "Machine press",
    });
  });

  test("so does one with a set added by that version", () => {
    const old = structuredClone(benchWorkout().session_template.workout);
    const item = old.sections![0]!.items![0]!;
    if (item.type === "exercise") {
      item.exercise = "machine_press";
      item.sets.push({ ...item.sets.at(-1)!, id: "00000000-0000-4000-8000-0000000000dd" });
    }
    const { here } = movedOver(benchWorkout(), [], LIST, old as Workout);
    expect(here.blocks[0]!.members[0]).toMatchObject({ typedKg: null });
    expect(JSON.stringify(planOps(here).ops)).not.toContain("50.000");
  });

  test("an exercise logged and then swapped out again is still known there", () => {
    const steps = [swap("i-bench", PLANK, false), DONE, swap("i-bench", PRESS, false)] as const;
    const { there, here } = movedOver(benchWorkout(), [...steps]);
    expect(factsOf(here, "plank")).toEqual(factsOf(there, "plank"));
    const back = swap("i-bench", listedExercise("bench_press", "Bench press"), false);
    const planned = movedOver(benchWorkout(), [swap("i-bench", PLANK, false), DONE, back]);
    expect(factsOf(planned.here, "plank")).toEqual(factsOf(planned.there, "plank"));
  });

  test("the same exercise with other sides after a round: that round is not asked for again", () => {
    const steps = [swap("m-a", ROW, true), DONE, DONE, DONE, swap("m-a", ROW, false)] as const;
    const { there, here } = movedOver(supersetWorkout(), [...steps]);
    expect(currentStep(there)).toMatchObject({ number: 2 });
    expect(toDo(here)).toEqual(toDo(there));
  });

  test("right x4, left x3 swapped after three rights: back to the plan there offers nothing", () => {
    const { there, here } = movedOver(uneven(), [DONE, DONE, DONE, swap("i-raise", PRESS, false)]);
    const back = swap("i-raise", listedExercise("raise", "Raise"), false);
    expect(planOps(reduce(there, back, T0 + 60_000)).ops).toEqual([]);
    expect(planOps(reduce(here, back, T0 + 60_000)).ops).toEqual([]);
  });

  test("without the list there, the name comes from the slug and nothing is lost", () => {
    const steps = [swap("i-bench", PLANK, false), add];
    const { there, here } = movedOver(benchWorkout(), steps, []);
    expect(here.blocks.map((b) => b.members[0]!.name)).toEqual(["Plank", "Dumbbell row"]);
    expect(here.blocks[0]!.members[0]!.measure).toBe("time");
    expect(performedSnapshot(here)).toEqual(performedSnapshot(there));
  });

  test("the next set starts from the set logged before it, as on the phone that logged it", () => {
    // No suggestion and no last time: set 2 follows set 1 (60 kg x 10), not the plan's 50 x 8.
    const noHistory = benchWorkout({ last: null, suggestion: { reason: "no_history", sets: [] } });
    const logged = { ...serverSet(0, 2), weight_kg: "60.000", reps: 10 };
    const state = restoreSession(detail("active", [logged]), noHistory);

    expect(currentStep(state)).toMatchObject({
      number: 2,
      values: { kg: "60.000", reps: 10, duration_s: null, distance_m: null },
    });
    const next = reduce(state, { type: "SET_DONE", setId: "set-next" }, T0 + 10 * 60_000);
    expect(next.sets["set-next"]).toMatchObject({ kg: "60.000", reps: 10 });
  });
});
