import { QueryClient } from "@tanstack/react-query";

import { api, ApiErrorClass, setQueryClient } from "../api/client";
import type { components } from "../api/schema";
import {
  createWorkout,
  type LoggedSet,
  reduce,
  type WorkoutState,
} from "../features/workout/workoutMachine";
import { findResumable, saveChange } from "../features/workout/workoutStore";
import { fakeMe, json, onItsWay, stubFetch } from "../test/render";
import { benchWorkout } from "../test/workoutFixtures";
import { db, rememberUser } from "./db";
import { countDeletes } from "./marks";
import { counts, loadSession, pending, saveSession, saveSet, startDelete } from "./queue";
import {
  BACKOFF_MAX_MS,
  createSyncer,
  onSynced,
  POLL_MS,
  type SyncDeps,
  toSessionUpsert,
  toSetUpsert,
  TRAINING_KEYS,
} from "./sync";

type SyncIn = components["schemas"]["SyncIn"];
type SyncResult = components["schemas"]["SyncResult"];
type Rejected = SyncResult["rejected"][number];

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function workout(sets = 1): WorkoutState {
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  for (let i = 1; i <= sets; i++) {
    state = reduce(state, { type: "SET_DONE", setId: `set-${i}` }, T0 + i * 30_000);
    state = reduce(state, { type: "REST_SKIP" }, T0 + i * 30_000 + 1000);
  }
  return state;
}

async function queueWorkout(state: WorkoutState) {
  await saveSession(state);
  for (const set of Object.values(state.sets)) await saveSet(state.sessionId, set);
}

/**
 * A stand-in for POST /sync that behaves like the server: rows by id, last write wins on
 * client_updated_at. `foreign` ids belong to someone else; `offline` makes every call fail.
 */
function fakeServer() {
  const server = {
    sessions: new Map<string, string>(),
    sets: new Map<string, { updated: string; pain: number | null | undefined }>(),
    foreign: new Set<string>(),
    consent: true,
    offline: false,
    /** The server stores the batch but the answer is lost on the way back. */
    loseAnswer: false,
    /** Ids the server cannot validate: a request containing one is refused whole (422). */
    invalid: new Set<string>(),
    statuses: new Map<string, SyncIn["sessions"][number]["status"]>(),
    bodies: [] as SyncIn[],
    async send(body: SyncIn): Promise<SyncResult> {
      server.bodies.push(body);
      if (server.offline) throw new Error("offline");
      const sent = [...body.sessions, ...body.sets].map((s) => s.id);
      if (sent.some((id) => server.invalid.has(id))) {
        throw new ApiErrorClass("validation_error", 422);
      }
      const accepted: string[] = [];
      const rejected: Rejected[] = [];
      for (const s of body.sessions) {
        if (server.foreign.has(s.id)) rejected.push({ id: s.id, code: "id_conflict" });
        else {
          server.sessions.set(s.id, s.client_updated_at);
          server.statuses.set(s.id, s.status);
          accepted.push(s.id);
        }
      }
      for (const s of body.sets) {
        if (server.foreign.has(s.id)) {
          rejected.push({ id: s.id, code: "id_conflict" });
          continue;
        }
        if (!server.sessions.has(s.session_id)) {
          rejected.push({ id: s.id, code: "unknown_session" });
          continue;
        }
        const old = server.sets.get(s.id);
        const pain = server.consent ? s.pain : null;
        if (!old || old.updated < s.client_updated_at) {
          server.sets.set(s.id, { updated: s.client_updated_at, pain });
        }
        accepted.push(s.id);
        if (s.pain != null && !server.consent) {
          rejected.push({ id: s.id, code: "health_consent_required" });
        }
      }
      if (server.loseAnswer) {
        server.loseAnswer = false;
        throw new Error("answer lost");
      }
      const ids = new Set([...body.sessions.map((s) => s.id), ...body.sets.map((s) => s.session_id)]);
      const sessions = [...ids]
        .filter((id) => server.statuses.has(id))
        .map((id) => ({ id, status: server.statuses.get(id)!, ended_at: null }));
      return { accepted_ids: accepted, rejected, sessions };
    },
  };
  return server;
}

function fakeTimers() {
  const timers = {
    scheduled: [] as { ms: number; run: () => void; cleared: boolean }[],
    set(run: () => void, ms: number) {
      timers.scheduled.push({ ms, run, cleared: false });
      return timers.scheduled.length - 1;
    },
    clear(handle: unknown) {
      const timer = timers.scheduled[handle as number];
      if (timer) timer.cleared = true;
    },
    /** The delay of the timer still waiting, if any. */
    waiting(): number | undefined {
      return timers.scheduled.filter((t) => !t.cleared).at(-1)?.ms;
    },
    /** Let the waiting timer go off now. */
    fire() {
      const timer = timers.scheduled.filter((t) => !t.cleared).at(-1)!;
      timer.cleared = true;
      timer.run();
    },
  };
  return timers;
}

function syncerFor(server: ReturnType<typeof fakeServer>, timers = fakeTimers()) {
  let n = 0;
  const deps: SyncDeps = {
    send: (body) => server.send(body),
    remove: async () => undefined,
    ready: async () => fakeMe.id,
    setTimer: timers.set,
    clearTimer: timers.clear,
    random: () => 0.5, // the middle of the jitter range: exactly the nominal delay
    newId: () => `new-${++n}`,
  };
  return createSyncer(deps);
}

test("sets go to the API with kg as decimal strings and ISO times", () => {
  const state = workout(1);
  expect(toSetUpsert(state.sets["set-1"]!, "s-1")).toMatchObject({
    id: "set-1",
    session_id: "s-1",
    item_id: "i-bench",
    exercise_slug: "bench_press",
    set_index: 0,
    kind: "working",
    weight_kg: "52.500",
    reps: 8,
    started_at: "2026-12-07T18:00:00.000Z",
    completed_at: "2026-12-07T18:00:30.000Z",
    deleted: false,
  });
  const removed = reduce(state, { type: "SET_REMOVE", setId: "set-1" }, T0 + 60_000);
  expect(toSetUpsert(removed.sets["set-1"]!, "s-1").deleted).toBe(true);
  expect(toSessionUpsert(state)).toMatchObject({ id: "s-1", status: "active", workout_id: "w-a" });
});

test("syncNow marks accepted as synced", async () => {
  const server = fakeServer();
  const state = workout(2);
  await queueWorkout(state);

  const outcome = await syncerFor(server).syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 0 });
  expect(await pending()).toEqual({ sessions: [], sets: [] });
  expect([...server.sets.keys()].sort()).toEqual(["set-1", "set-2"]);
  // A session goes before its sets.
  expect(server.bodies[0]!.sessions.map((s) => s.id)).toEqual(["s-1"]);
});

test("failed network keeps items pending and backs off", async () => {
  const server = fakeServer();
  server.offline = true;
  const timers = fakeTimers();
  const syncer = syncerFor(server, timers);
  await queueWorkout(workout(1));

  const delays: (number | undefined)[] = [];
  for (let i = 0; i < 10; i++) {
    expect(await syncer.syncNow()).toEqual({ reached: false, pending: 2, failed: 0 });
    delays.push(timers.waiting());
  }
  expect(delays).toEqual([
    2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, BACKOFF_MAX_MS, BACKOFF_MAX_MS,
  ]);
  expect(syncer.status()).toMatchObject({ pending: 2, stalled: true });

  // Back online: the waiting timer sends everything, and the back-off starts from 2 s again.
  server.offline = false;
  timers.fire();
  // The status follows the store by a moment, so it is the one to wait for.
  await vi.waitFor(() => expect(syncer.status()).toMatchObject({ pending: 0, stalled: false }));
  expect((await counts()).pending).toBe(0);
  expect(timers.waiting()).toBeUndefined();
});

describe("too many requests (429)", () => {
  /** A syncer on the real `api()`, with a server that refuses until `open` is set. */
  function limited(retryAfter: string | null) {
    const server = { open: false, accepts: fakeServer() };
    const refusal = () =>
      new Response(JSON.stringify({ error: { code: "rate_limited", detail: null } }), {
        status: 429,
        headers: retryAfter === null ? {} : { "Retry-After": retryAfter },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path: string, init: RequestInit) =>
        server.open
          ? json(await server.accepts.send(JSON.parse(init.body as string) as SyncIn))
          : refusal(),
      ),
    );
    const timers = fakeTimers();
    const syncer = createSyncer({
      send: (body) => api("/api/v1/sync", { method: "POST", json: body }),
      remove: async () => undefined,
      ready: async () => fakeMe.id,
      setTimer: timers.set,
      clearTimer: timers.clear,
      random: () => 0.5,
      newId: () => "new",
    });
    return { server, syncer, timers };
  }

  test("keeps every set, waits as long as the server asks, then sends them all", async () => {
    const { server, syncer, timers } = limited("40");
    await queueWorkout(workout(3));

    expect(await syncer.syncNow()).toEqual({ reached: false, pending: 4, failed: 0 });

    // Not split in halves to look for a bad item, as a refused batch would be.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await pending()).sets.map((s) => s.id).sort()).toEqual(["set-1", "set-2", "set-3"]);
    expect(timers.waiting()).toBe(40_000);

    server.open = true;
    timers.fire();
    await vi.waitFor(async () => expect(await counts()).toEqual({ pending: 0, failed: 0 }));
    expect([...server.accepts.sets.keys()].sort()).toEqual(["set-1", "set-2", "set-3"]);
  });

  test("without Retry-After it backs off like a failed network", async () => {
    const { syncer, timers } = limited(null);
    await queueWorkout(workout(1));

    await syncer.syncNow();

    expect(timers.waiting()).toBe(2_000);
  });

  test("a short Retry-After does not shorten the back-off, a huge one is capped", async () => {
    const short = limited("1");
    await queueWorkout(workout(1));
    await short.syncer.syncNow();
    await short.syncer.syncNow();
    expect(short.timers.waiting()).toBe(4_000);

    const huge = limited("86400");
    await huge.syncer.syncNow();
    expect(huge.timers.waiting()).toBe(BACKOFF_MAX_MS);
    expect(await counts()).toEqual({ pending: 2, failed: 0 });
  });
});

test("while something waits and the server is fine, it polls every 30 s", async () => {
  const server = fakeServer();
  const timers = fakeTimers();
  const syncer = syncerFor(server, timers);
  await syncer.syncNow();
  expect(timers.waiting()).toBeUndefined();

  await saveSet("s-1", workout(1).sets["set-1"]!);
  syncer.nudge();
  expect(timers.waiting()).toBe(POLL_MS);
});

test("id_conflict re-queues with new id once", async () => {
  const server = fakeServer();
  server.foreign.add("set-1");
  const state = workout(2);
  await queueWorkout(state);

  const outcome = await syncerFor(server).syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sets.keys()].sort()).toEqual(["new-1", "set-2"]);
  const local = await loadSession("s-1");
  expect(Object.keys(local!.sets).sort()).toEqual(["new-1", "set-2"]);
  // The set logged last was the renamed one? It points at its new id either way.
  expect(local!.sets[local!.lastSetId!]).toBeDefined();
});

test("a kept answer that cannot be updated for a new id does not stop the sync", async () => {
  const server = fakeServer();
  server.foreign.add("s-1");
  await queueWorkout(workout(1));
  const other = { ...workout(0), sessionId: "s-2" };
  await queueWorkout(other);
  // A copy that cannot be read: working it out again under the new id throws.
  await (await db()).put("prepared", { key: "broken", prepared: null as never, savedAt: 0 });

  const outcome = await syncerFor(server).syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sessions.keys()].sort()).toEqual(["new-1", "s-2"]);
  // Each workout and set was settled by the answer that had it: s-2 went once.
  expect(server.bodies.flatMap((b) => b.sessions).filter((s) => s.id === "s-2")).toHaveLength(1);
});

test("an id that conflicts twice is given up, not retried forever", async () => {
  const server = fakeServer();
  server.foreign.add("set-1");
  server.foreign.add("new-1");
  await queueWorkout(workout(1));

  const syncer = syncerFor(server);
  const outcome = await syncer.syncNow();
  await syncer.syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 1 });
  const sent = server.bodies.flatMap((b) => b.sets.map((s) => s.id));
  expect(sent).toEqual(["set-1", "new-1"]);
  expect(syncer.status()).toMatchObject({ failed: 1 });
});

test("a later edit of a renamed set goes to its new id", async () => {
  const server = fakeServer();
  server.foreign.add("set-1");
  const state = workout(1);
  await queueWorkout(state);
  const syncer = syncerFor(server);
  await syncer.syncNow();

  // The open screen still knows the old id.
  const edited = reduce(state, { type: "SET_NOTE", setId: "set-1", note: "easy" }, T0 + 90_000);
  await saveSet("s-1", edited.sets["set-1"]!);
  await syncer.syncNow();

  expect(Object.keys((await loadSession("s-1"))!.sets)).toEqual(["new-1"]);
  expect([...server.sets.keys()]).toEqual(["new-1"]);
});

test("a session id that conflicts moves to a new id with its sets", async () => {
  const server = fakeServer();
  server.foreign.add("s-1");
  await queueWorkout(workout(1));

  const outcome = await syncerFor(server).syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sessions.keys()]).toEqual(["new-1"]);
  expect([...server.sets.keys()]).toEqual(["set-1"]);
  expect((await loadSession("s-1"))?.sessionId).toBe("new-1");
});

test("retry of same batch is safe", async () => {
  const server = fakeServer();
  server.loseAnswer = true;
  await queueWorkout(workout(2));
  const syncer = syncerFor(server);

  expect((await syncer.syncNow()).reached).toBe(false);
  expect((await syncer.syncNow()).reached).toBe(true);

  // Sent twice, stored once each.
  expect(server.bodies).toHaveLength(2);
  expect(server.sessions.size).toBe(1);
  expect(server.sets.size).toBe(2);
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("health_consent_required: stored without pain, and pain is dropped here", async () => {
  const server = fakeServer();
  server.consent = false;
  const state = reduce(workout(1), { type: "SET_PAIN", setId: "set-1", value: 6 }, T0 + 90_000);
  await queueWorkout(state);

  expect(await syncerFor(server).syncNow()).toEqual({ reached: true, pending: 0, failed: 0 });
  expect((await loadSession("s-1"))!.sets["set-1"]!.pain).toBeNull();
  expect(server.sets.get("set-1")!.pain).toBeNull();
});

test("an edit made while a batch is on its way stays pending", async () => {
  const server = fakeServer();
  const state = workout(1);
  await queueWorkout(state);
  const note = { type: "SET_NOTE", setId: "set-1", note: "felt good" } as const;
  const edited = reduce(state, note, T0 + 90_000);
  const send = server.send;
  server.send = async (body) => {
    await saveSet("s-1", edited.sets["set-1"]!); // the user edits the set meanwhile
    server.send = send;
    return send(body);
  };
  const syncer = syncerFor(server);

  await syncer.syncNow();
  // The first answer covered the old version; the syncer goes round again for the new one.
  expect(server.bodies.at(-1)!.sets[0]!.note).toBe("felt good");
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("sends at most 500 sets per request", async () => {
  const server = fakeServer();
  const state = workout(1);
  await saveSession(state);
  const set = state.sets["set-1"]!;
  for (let i = 0; i < 1201; i++) {
    const copy: LoggedSet = { ...set, id: `bulk-${String(i).padStart(4, "0")}` };
    await saveSet("s-1", copy);
  }

  await syncerFor(server).syncNow();

  expect(server.bodies.map((b) => b.sets.length)).toEqual([500, 500, 201]);
  expect(server.sets.size).toBe(1201);
});

test("one item the server refuses as invalid does not hold back the others", async () => {
  const server = fakeServer();
  server.invalid.add("set-2");
  const timers = fakeTimers();
  const syncer = syncerFor(server, timers);
  await queueWorkout(workout(3));

  const outcome = await syncer.syncNow();

  expect(outcome).toEqual({ reached: true, pending: 0, failed: 1 });
  expect([...server.sets.keys()].sort()).toEqual(["set-1", "set-3"]);
  expect(syncer.status()).toMatchObject({ failed: 1, stalled: false });
  expect(timers.waiting()).toBeUndefined(); // no back-off: the server answered
});

test("a set for a session deleted on the server sends the session again, once", async () => {
  const server = fakeServer();
  const state = workout(1);
  await queueWorkout(state);
  const syncer = syncerFor(server);
  await syncer.syncNow();

  server.sessions.clear(); // deleted on the server (no tombstone)
  server.sets.clear();
  const edited = reduce(state, { type: "SET_NOTE", setId: "set-1", note: "again" }, T0 + 90_000);
  await saveSet("s-1", edited.sets["set-1"]!);

  expect(await syncer.syncNow()).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sessions.keys()]).toEqual(["s-1"]);
  expect([...server.sets.keys()]).toEqual(["set-1"]);
});

test("a set logged while Today hears the workout was finished elsewhere is sent, then let go", async () => {
  setQueryClient(new QueryClient());
  const server = fakeServer();
  const syncer = syncerFor(server);
  const state = workout(1);
  await queueWorkout(state);
  await syncer.syncNow();

  // Finished on a tablet. On weak signal the answer about it is slow; a set is logged meanwhile.
  const finished = { id: "s-1", status: "finished" };
  const late = onItsWay(finished);
  stubFetch({ "GET /api/v1/sessions/s-1": late.answer });
  const finding = findResumable();
  await late.asked;
  await saveChange(state, reduce(state, { type: "SET_DONE", setId: "set-2" }, T0 + 60_000));
  late.arrive();
  await finding;

  expect(await syncer.syncNow()).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sets.keys()]).toEqual(["set-1", "set-2"]);

  // Everything is on the server: the next time Today opens, the phone lets go of the workout.
  stubFetch({ "GET /api/v1/sessions/s-1": () => json(finished) });
  expect(await findResumable()).toBeNull();
  expect(await loadSession("s-1")).toBeNull();
  expect(await (await db()).count("sets")).toBe(0);
});

test("a workout let go of with its screen open: the next set is sent, and none twice", async () => {
  setQueryClient(new QueryClient());
  const server = fakeServer();
  const syncer = syncerFor(server);
  const state = workout(1);
  await queueWorkout(state);
  await syncer.syncNow();
  stubFetch({ "GET /api/v1/sessions/s-1": () => json({ id: "s-1", status: "finished" }) });
  await findResumable();

  await saveChange(state, reduce(state, { type: "SET_DONE", setId: "set-2" }, T0 + 60_000));
  expect(Object.keys((await loadSession("s-1"))!.sets)).toEqual(["set-1", "set-2"]);

  expect(await syncer.syncNow()).toEqual({ reached: true, pending: 0, failed: 0 });
  expect([...server.sets.keys()]).toEqual(["set-1", "set-2"]);
  await findResumable(); // everything is on the server: let go of again
  expect(await loadSession("s-1")).toBeNull();
});

// ---- Fixing and removing logged sets (plan 2 Task 4)

test("a removed set is sent once, with deleted: true", async () => {
  const server = fakeServer();
  const state = workout(2);
  await queueWorkout(state);
  const syncer = syncerFor(server);
  await syncer.syncNow();

  const removed = reduce(state, { type: "SET_REMOVE", setId: "set-1" }, T0 + 120_000);
  await saveChange(state, removed);
  await syncer.syncNow();
  await syncer.syncNow();

  const sent = server.bodies.flatMap((b) => b.sets).filter((s) => s.deleted);
  expect(sent.map((s) => s.id)).toEqual(["set-1"]);
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("a set removed and restored before sending is sent alive", async () => {
  const server = fakeServer();
  const state = workout(1);
  await queueWorkout(state);
  const removed = reduce(state, { type: "SET_REMOVE", setId: "set-1" }, T0 + 120_000);
  await saveChange(state, removed);
  const restored = reduce(removed, { type: "SET_RESTORE", setId: "set-1" }, T0 + 121_000);
  await saveChange(removed, restored);

  await syncerFor(server).syncNow();

  const sent = server.bodies.flatMap((b) => b.sets);
  expect(sent.map((s) => [s.id, s.deleted])).toEqual([["set-1", false]]);
});

test("a set fixed while a send is on its way is sent again", async () => {
  const server = fakeServer();
  const state = workout(1);
  await queueWorkout(state);
  const fix = { type: "SET_EDIT", setId: "set-1", values: { kg: "80.000" } } as const;
  const fixed = reduce(state, fix, T0 + 90_000);
  const send = server.send;
  server.send = async (body) => {
    await saveChange(state, fixed); // the user corrects 800 to 80 meanwhile
    server.send = send;
    return send(body);
  };

  await syncerFor(server).syncNow();

  expect(server.bodies.at(-1)!.sets.map((s) => s.weight_kg)).toEqual(["80.000"]);
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("a sync asked for while a run is finishing is not lost", async () => {
  // Finish: the run that sent the workout is in its last steps when Fix a set saves 80 and
  // asks for a sync; that call must send the fix, not return the run that is ending.
  const server = fakeServer();
  const finished = workout(3);
  await queueWorkout(finished);
  const fix = { type: "SET_EDIT", setId: "set-3", values: { kg: "80.000" } } as const;
  const fixed = reduce(finished, fix, T0 + 1e6);
  let asked: Promise<unknown> | null = null;
  const timers = fakeTimers();
  const syncer = createSyncer({
    send: (body) => server.send(body),
    remove: async () => undefined,
    ready: async () => fakeMe.id,
    setTimer: timers.set,
    clearTimer: timers.clear,
    random: () => 0.5,
    newId: () => "new",
    // Runs after the last send of the run and before it ends.
    synced: () => {
      asked ??= saveSet("s-1", fixed.sets["set-3"]!).then(() => syncer.syncNow());
    },
  });

  await syncer.syncNow();
  await vi.waitFor(() => expect(asked).not.toBeNull());
  expect(await asked).toMatchObject({ reached: true, pending: 0 });
  expect(server.bodies.at(-1)!.sets.map((s) => [s.id, s.weight_kg])).toEqual([
    ["set-3", "80.000"],
  ]);
  expect(timers.waiting()).toBeUndefined();
});

test("the network back while a send is failing: it tries again at once, not after the wait", async () => {
  const server = fakeServer();
  server.offline = true;
  const timers = fakeTimers();
  const syncer = syncerFor(server, timers);
  await queueWorkout(workout(1));
  let back: Promise<unknown> | null = null;
  const send = server.send;
  server.send = async () => {
    // The "online" event comes while this request is failing.
    server.send = send;
    server.offline = false;
    back = syncer.retryNow();
    throw new Error("offline");
  };

  await syncer.syncNow();

  expect(await back).toMatchObject({ reached: true, pending: 0 });
  expect(timers.waiting()).toBeUndefined();
});

// ---- Deletes (all of what the user sees of them: deletes.test.ts)

describe("a delete", () => {
  afterEach(() => vi.useRealTimers());

  async function deleting(remove: () => Promise<void>) {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    const timers = fakeTimers();
    const asked: string[] = [];
    const syncer = createSyncer({
      send: (body) => fakeServer().send(body),
      remove: (id) => {
        asked.push(id);
        return remove();
      },
      ready: async () => fakeMe.id,
      setTimer: timers.set,
      clearTimer: timers.clear,
      random: () => 0.5,
      newId: () => "new",
    });
    await rememberUser(fakeMe as never);
    await queueWorkout(workout(1));
    await startDelete("s-1");
    return { syncer, timers, asked };
  }

  test("without a definite answer waits as long as a sync that failed", async () => {
    const { syncer, timers, asked } = await deleting(async () => {
      throw new ApiErrorClass("busy", 429);
    });
    const delays: (number | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      expect(await syncer.syncNow()).toEqual({ reached: false, pending: 1, failed: 0 });
      delays.push(timers.waiting());
    }
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000]);
    expect(asked).toHaveLength(4);
  });

  test("the server has no time for waits as long as it asks", async () => {
    const { syncer, timers } = await deleting(async () => {
      throw new ApiErrorClass("rate_limited", 429, null, 40_000);
    });

    expect(await syncer.syncNow()).toEqual({ reached: false, pending: 1, failed: 0 });

    expect(timers.waiting()).toBe(40_000);
  });

  test("of something unsent is sent once more after a minute, without being asked", async () => {
    const { syncer, timers, asked } = await deleting(async () => undefined);
    expect(await syncer.syncNow()).toEqual({ reached: true, pending: 0, failed: 0 });
    expect(timers.waiting()).toBe(POLL_MS);

    await syncer.syncNow();
    expect(asked).toHaveLength(1); // not yet
    expect(timers.waiting()).toBe(POLL_MS);
    vi.setSystemTime(T0 + 61_000);
    await syncer.syncNow();
    expect(asked).toHaveLength(2);
    expect(timers.waiting()).toBeUndefined();
  });

  test("is not sent while someone else is signed in", async () => {
    const { syncer, asked } = await deleting(async () => undefined);
    const theirs = createSyncer({
      send: (body) => fakeServer().send(body),
      remove: async (id) => void asked.push(id),
      ready: async () => "someone-else",
      setTimer: () => 0,
      clearTimer: () => undefined,
      random: () => 0.5,
      newId: () => "new",
    });
    await theirs.syncNow();
    expect(asked).toEqual([]);
    expect(await countDeletes()).toBe(1);
    await syncer.syncNow();
    expect(asked).toEqual(["s-1"]);
  });
});

describe("deletes that get no answer", () => {
  afterEach(() => vi.useRealTimers());

  /** Workouts being deleted, another one with a set to send, and how each DELETE is answered. */
  async function waiting(ids: string[], remove: (id: string) => Promise<void>) {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    const [server, timers] = [fakeServer(), fakeTimers()];
    const asked: string[] = [];
    const deps: SyncDeps = {
      send: (body) => server.send(body),
      remove: (id) => {
        asked.push(id);
        return remove(id);
      },
      ready: async () => fakeMe.id,
      setTimer: timers.set,
      clearTimer: timers.clear,
      random: () => 0.5,
      newId: () => "new",
    };
    await rememberUser(fakeMe as never);
    for (const id of ids) {
      await saveSession({ ...workout(0), sessionId: id });
      await startDelete(id);
    }
    await queueWorkout({ ...workout(1), sessionId: "other" });
    /** Let the time for the DELETE under way run out, if there is any. */
    const timeUp = () => {
      if (timers.waiting() !== undefined) timers.fire();
    };
    return { server, timers, asked, timeUp, deps, syncer: createSyncer(deps) };
  }
  const never = () => new Promise<void>(() => undefined);

  test.each([[["a"]], [["a", "b", "c"]]])("%j: another workout's set is sent all the same", async (ids) => {
    const { server, asked, timeUp, syncer } = await waiting(ids, never);
    void syncer.syncNow();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    timeUp();

    await vi.waitFor(() => expect([...server.sets.keys()]).toEqual(["set-1"]));
    expect(asked).toHaveLength(1); // the others wait for the next run
    await vi.waitFor(async () => expect(await countDeletes()).toBe(ids.length));
  });

  test("the one that got no answer goes last the next time, so the others get their turn", async () => {
    const { asked, timeUp, syncer } = await waiting(["a", "b", "c"], (id) =>
      id === "a" ? never() : Promise.resolve(),
    );
    const first = syncer.syncNow();
    await vi.waitFor(() => expect(asked).toEqual(["a"]));
    timeUp();
    expect(await first).toMatchObject({ reached: false, pending: 3 });

    void syncer.syncNow();
    await vi.waitFor(() => expect(asked).toEqual(["a", "b", "c", "a"]));
    expect(await countDeletes()).toBe(1);
  });

  test("the back-off of the run before does not ask for one more run", async () => {
    const { timers, asked, timeUp, syncer } = await waiting(["a"], never);
    const first = syncer.syncNow();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    timeUp();
    await first;
    expect(timers.waiting()).toBe(2_000);

    let ended = false;
    void syncer.syncNow().then(() => (ended = true)); // say, signing out
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    // Eight seconds go by: every timer set by now goes off, the shortest first.
    for (const timer of timers.scheduled.filter((t) => !t.cleared).sort((a, b) => a.ms - b.ms)) {
      timer.cleared = true;
      timer.run();
    }
    await vi.waitFor(() => expect(ended).toBe(true));
    expect(asked).toHaveLength(2);
    expect(timers.waiting()).toBe(4_000); // the delete still has its next try
  });

  test("slow answers count together: a run waits for its deletes once", async () => {
    const { server, asked, syncer } = await waiting(["a", "b", "c"], async () => {
      vi.setSystemTime(Date.now() + 5_000);
      throw new ApiErrorClass("busy", 503);
    });
    await syncer.syncNow();
    expect(asked).toHaveLength(2);
    expect([...server.sets.keys()]).toEqual(["set-1"]);
  });

  test("a set logged as such a run ends is sent at once, not after the back-off", async () => {
    const { server, asked, timeUp, deps } = await waiting(["a"], never);
    const next = { ...workout(2), sessionId: "other" };
    let logged = false;
    const syncer = createSyncer({
      ...deps,
      send: async (body) => {
        const answer = await server.send(body);
        if (body.sets.length > 0) logged = true;
        return answer;
      },
    });
    // The counts are the last thing a run looks at; the set is saved just after that.
    const stop = syncer.subscribe(() => {
      if (!logged || !syncer.status().stalled) return;
      stop();
      void saveSet("other", next.sets["set-2"]!);
      void syncer.syncNow();
    });
    void syncer.syncNow();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    timeUp();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    timeUp();
    await vi.waitFor(() => expect([...server.sets.keys()]).toEqual(["set-1", "set-2"]));
  });
});

// ---- After a sync (plan 2 Task 5)

test("a sync that sent a finished or fixed workout calls synced; an active one not", async () => {
  const server = fakeServer();
  let synced = 0;
  const timers = fakeTimers();
  const syncer = createSyncer({
    send: (body) => server.send(body),
    remove: async () => undefined,
    ready: async () => fakeMe.id,
    setTimer: timers.set,
    clearTimer: timers.clear,
    random: () => 0.5,
    newId: () => "new",
    synced: () => synced++,
  });

  await queueWorkout(workout(1)); // still going on
  await syncer.syncNow();
  expect(synced).toBe(0);

  const finished = workout(3);
  expect(finished.status).toBe("finished");
  await queueWorkout(finished);
  await syncer.syncNow();
  expect(synced).toBe(1);

  // A set fixed afterwards: only the set goes, and the workout it belongs to is finished.
  const edit = { type: "SET_EDIT", setId: "set-1", values: { reps: 5 } } as const;
  const fixed = reduce(finished, edit, T0 + 1e6);
  await saveSet("s-1", fixed.sets["set-1"]!);
  await syncer.syncNow();
  expect(synced).toBe(2);

  await syncer.syncNow(); // nothing to send
  expect(synced).toBe(2);
});

test("onSynced makes today, prepare and progress stale, and nothing else", async () => {
  const client = new QueryClient();
  setQueryClient(client);
  for (const key of TRAINING_KEYS) client.setQueryData(key, 1);
  client.setQueryData(["progress", "strength", "12w"], 1);
  client.setQueryData(["plans"], 1);

  await onSynced();

  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  expect(TRAINING_KEYS.map(stale)).toEqual([true, true]);
  expect(stale(["progress", "strength", "12w"])).toBe(true);
  expect(stale(["plans"])).toBe(false);
});
