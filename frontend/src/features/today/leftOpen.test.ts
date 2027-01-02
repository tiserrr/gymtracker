// A workout left open: when Today may ask about it, and what each answer does. Invented data.
import { QueryClient } from "@tanstack/react-query";

import { getQueryClient, ME_KEY, setQueryClient } from "../../api/client";
import { clearOfflineData, db, rememberUser } from "../../offline/db";
import { loadSession } from "../../offline/queue";
import { syncer, syncNow, type SyncIn } from "../../offline/sync";
import { fakeMe, json } from "../../test/render";
import { syncRows } from "../../test/syncServer";
import { benchWorkout } from "../../test/workoutFixtures";
import { createWorkout, reduce, type WorkoutEvent, type WorkoutState } from "../workout/workoutMachine";
import { saveChange } from "../workout/workoutStore";
import { discardLeftOpen, finishLeftOpen, GoneOnWith, leftOpen } from "./leftOpen";

const T0 = Date.parse("2026-12-16T18:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const S = "s-1";

let server: ReturnType<typeof syncRows> & { offline: boolean };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  server = { ...syncRows(), offline: false };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (server.offline) throw new TypeError("Failed to fetch");
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.endsWith("/auth/me")) return json(fakeMe);
    if (path.endsWith("/sync")) return json(server.sync(JSON.parse(String(init!.body)) as SyncIn));
    if (path.endsWith("/prepared")) return json(benchWorkout());
    if (init?.method === "DELETE") {
      return new Response(null, { status: server.remove(S) ? 204 : 404 });
    }
    const found = path.endsWith(`/sessions/${S}`) ? server.detail(S) : undefined;
    return found ? json(found) : json({ error: { code: "session_not_found" } }, 404);
  });
  setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  getQueryClient().setQueryData(ME_KEY, fakeMe);
  await rememberUser(fakeMe);
});
afterEach(async () => {
  syncer.reset();
  vi.useRealTimers();
  await clearOfflineData();
});

async function tap(state: WorkoutState, at: number, ...events: WorkoutEvent[]) {
  vi.setSystemTime(at);
  for (const event of events) {
    const after = reduce(state, event, at);
    await saveChange(state, after);
    state = after;
  }
  return state;
}
const SET = (n: number): WorkoutEvent => ({ type: "SET_DONE", setId: `set-${n}` });

/** Begun at T0 with `sets` of its three sets logged, 5 minutes apart; the last rest never ended. */
async function begun(sets: number): Promise<WorkoutState> {
  const prepared = benchWorkout();
  let state = createWorkout({ owner: fakeMe.id, sessionId: S, planId: "plan-1", prepared });
  state = reduce(state, { type: "START" }, T0);
  await saveChange(null, state);
  for (let n = 1; n <= sets; n += 1) {
    if (n > 1) state = await tap(state, T0 + n * 5 * MIN - MIN, { type: "REST_SKIP" });
    state = await tap(state, T0 + n * 5 * MIN, SET(n));
  }
  return state;
}

/** This is another device now, with nothing of the workout. */
async function elsewhere() {
  await syncNow();
  await clearOfflineData();
  await rememberUser(fakeMe);
}

describe("when Today may ask", () => {
  test("12 hours after the last thing done in it, not after the start", async () => {
    await begun(2);
    const last = T0 + 10 * MIN;
    expect(await leftOpen(S, last + 12 * HOUR - 1)).toBeNull();
    expect(await leftOpen(S, last + 12 * HOUR)).toEqual({
      sessionId: S,
      name: "Day A",
      startedAt: T0,
      touchedAt: last,
      lastSetAt: last,
    });
  });

  test("a set taken away or added is something done in it", async () => {
    await tap(await begun(2), T0 + 3 * HOUR, { type: "SET_REMOVE", setId: "set-2" });
    const found = await leftOpen(S, T0 + 20 * HOUR);
    expect(found).toMatchObject({ touchedAt: T0 + 3 * HOUR, lastSetAt: T0 + 5 * MIN });
    expect(await leftOpen(S, T0 + 14 * HOUR)).toBeNull();
  });

  test("without a set there is nothing to finish", async () => {
    await begun(0);
    expect(await leftOpen(S, T0 + 13 * HOUR)).toMatchObject({ touchedAt: T0, lastSetAt: null });
  });

  test("on another device it is judged by the server's copy, and is not kept there", async () => {
    await begun(2);
    const here = await leftOpen(S, T0 + 13 * HOUR);
    await elsewhere();
    expect(await leftOpen(S, T0 + 13 * HOUR)).toEqual(here);
    expect(await leftOpen(S, T0 + 11 * HOUR)).toBeNull();
    expect(await (await db()).count("sessions")).toBe(0);
  });

  test("not about one that is finished, here or on another device", async () => {
    await begun(3);
    expect(await leftOpen(S, T0 + 13 * HOUR)).toBeNull();
    await elsewhere();
    expect(await leftOpen(S, T0 + 13 * HOUR)).toBeNull();
  });

  test("asking changes nothing", async () => {
    const state = await begun(2);
    await syncNow();
    const before = structuredClone(server.detail(S));
    await leftOpen(S, T0 + 40 * HOUR);
    await syncNow();
    expect(server.detail(S)).toEqual(before);
    expect(await loadSession(S)).toMatchObject({ status: "active", sets: state.sets });
  });
});

/** Begun here with one set, then gone on with on a tablet: `at` it logged set 2, maybe after a swap. */
async function goneOnElsewhere(at: number, slug?: string) {
  await begun(1);
  await syncNow();
  tabletLogs(at, slug);
}

function tabletLogs(at: number, slug?: string) {
  const time = new Date(at).toISOString();
  const session = structuredClone(server.sessions.get(S)!);
  const set = { ...server.sets.get("set-1")!, id: "set-2", set_index: 1 };
  if (slug) {
    session.client_updated_at = time;
    const snapshot = JSON.stringify(session.snapshot).replaceAll(set.exercise_slug, slug);
    session.snapshot = JSON.parse(snapshot) as typeof session.snapshot;
    set.exercise_slug = slug;
  }
  Object.assign(set, { started_at: time, completed_at: time, client_updated_at: time });
  server.sync({ sessions: [session], sets: [set] });
}

describe("begun on this phone, gone on with on a tablet", () => {
  const LATER = T0 + 2 * HOUR;

  test("is not left open while the tablet goes on", async () => {
    await goneOnElsewhere(T0 + 13 * HOUR);
    expect(await leftOpen(S, T0 + 13 * HOUR + MIN)).toBeNull();
  });

  test("the question says what both have", async () => {
    await goneOnElsewhere(LATER);
    expect(await leftOpen(S, T0 + 13 * HOUR)).toBeNull();
    const found = await leftOpen(S, T0 + 14 * HOUR);
    expect(found).toMatchObject({ startedAt: T0, touchedAt: LATER, lastSetAt: LATER });
  });

  test("Finish it ends it at the tablet's last set, with its sets and its swap", async () => {
    await goneOnElsewhere(LATER, "Dumbbell_Bench_Press");
    const now = T0 + 20 * HOUR;
    const done = await finishLeftOpen((await leftOpen(S, now))!);
    expect(Object.keys(done.sets).sort()).toEqual(["set-1", "set-2"]);
    await syncNow();
    const stored = server.detail(S)!;
    expect(stored).toMatchObject({ status: "finished", ended_at: new Date(LATER).toISOString() });
    expect(stored.sets.map((set) => set.id).sort()).toEqual(["set-1", "set-2"]);
    expect(JSON.stringify(stored.snapshot)).toContain("Dumbbell_Bench_Press");
  });

  test("Finish it keeps a set that only this phone has", async () => {
    await goneOnElsewhere(LATER);
    server.offline = true;
    const state = (await loadSession(S))!;
    await tap(state, T0 + HOUR, { type: "REST_SKIP" }, { type: "SET_DONE", setId: "set-3" });
    server.offline = false;
    const now = T0 + 20 * HOUR;
    await finishLeftOpen((await leftOpen(S, now))!);
    await syncNow();
    const stored = server.detail(S)!;
    expect(stored.sets.map((set) => set.id).sort()).toEqual(["set-1", "set-2", "set-3"]);
    expect(stored).toMatchObject({ status: "finished", ended_at: new Date(LATER).toISOString() });
  });

  test.each([
    ["Finish it", finishLeftOpen],
    ["Discard", discardLeftOpen],
  ])("%s does nothing if the tablet went on since the question", async (_, answer) => {
    await begun(1);
    await syncNow();
    const now = T0 + 14 * HOUR;
    const asked = (await leftOpen(S, now))!;
    tabletLogs(now + MIN);
    await expect(answer(asked)).rejects.toThrow(GoneOnWith);
    expect(server.detail(S)).toMatchObject({ status: "active" });
    expect(server.detail(S)!.sets).toHaveLength(2);
  });

  test("a swap made on the tablet stays, also when this phone logged the last set", async () => {
    await goneOnElsewhere(LATER, "Dumbbell_Bench_Press");
    const state = (await loadSession(S))!;
    await tap(state, T0 + 3 * HOUR, { type: "REST_SKIP" }, { type: "SET_DONE", setId: "set-3" });
    const now = T0 + 20 * HOUR;
    const done = await finishLeftOpen((await leftOpen(S, now))!);
    expect(Object.keys(done.sets).sort()).toEqual(["set-1", "set-2", "set-3"]);
    await syncNow();
    const stored = server.detail(S)!;
    expect(JSON.stringify(stored.snapshot)).toContain("Dumbbell_Bench_Press");
    expect(stored).toMatchObject({
      status: "finished",
      ended_at: new Date(T0 + 3 * HOUR).toISOString(),
    });
    expect(stored.sets).toHaveLength(3);
  });

  test("a set added on this phone stays, also when the tablet logged the last one", async () => {
    await begun(1);
    await syncNow();
    server.offline = true;
    const before = (await loadSession(S))!;
    const setKey = before.blocks[0]!.members[0]!.sets.at(-1)!.key;
    await tap(before, T0 + HOUR, { type: "ADD_SET", setKey });
    server.offline = false;
    tabletLogs(LATER);
    const now = T0 + 20 * HOUR;
    const done = await finishLeftOpen((await leftOpen(S, now))!);
    const planned = before.blocks[0]!.members[0]!.sets.length;
    expect(done.blocks[0]!.members[0]!.sets).toHaveLength(planned + 1);
    expect(Object.keys(done.sets).sort()).toEqual(["set-1", "set-2"]);
    expect(done.endedAt).toBe(LATER);
  });

  test("a set taken away on the tablet does not count", async () => {
    await begun(2);
    await syncNow();
    const row = server.sets.get("set-2")!;
    const client_updated_at = new Date(T0 + HOUR).toISOString();
    server.sync({ sessions: [], sets: [{ ...row, deleted: true, client_updated_at }] });
    const found = (await leftOpen(S, T0 + 20 * HOUR))!;
    expect(found.lastSetAt).toBe(T0 + 5 * MIN);
    const done = await finishLeftOpen(found);
    expect(Object.keys(done.sets)).toEqual(["set-1"]);
    expect(done.endedAt).toBe(T0 + 5 * MIN);
  });

  test.each([
    ["Finish it", finishLeftOpen],
    ["Discard", discardLeftOpen],
  ])("%s does not bring back one that was deleted on the tablet", async (_, answer) => {
    await begun(2);
    await syncNow();
    const now = T0 + 20 * HOUR;
    const asked = (await leftOpen(S, now))!;
    server.remove(S);
    await expect(answer(asked)).rejects.toThrow(GoneOnWith);
    await syncNow();
    expect(server.detail(S)).toBeUndefined();
    expect(await leftOpen(S, now)).toBeNull();
  });

  test("finished on the tablet: no question", async () => {
    await goneOnElsewhere(LATER);
    const session = server.sessions.get(S)!;
    const ended_at = new Date(LATER).toISOString();
    server.sync({ sessions: [{ ...session, status: "finished", ended_at }], sets: [] });
    expect(await leftOpen(S, T0 + 20 * HOUR)).toBeNull();
  });
});

describe("the answers", () => {
  const NOW = T0 + 14 * HOUR;
  const ask = async () => (await leftOpen(S, NOW))!;

  test.each([
    ["on this phone", async () => undefined],
    ["on another device", elsewhere],
  ])("Finish it, %s: ended at its last set, every set kept once", async (_, move) => {
    await begun(2);
    await move();
    vi.setSystemTime(NOW);
    const done = await finishLeftOpen(await ask());

    expect(done).toMatchObject({ status: "finished", endedAt: T0 + 10 * MIN });
    await syncNow();
    const stored = server.detail(S)!;
    expect(stored).toMatchObject({
      status: "finished",
      ended_at: new Date(T0 + 10 * MIN).toISOString(),
    });
    expect(stored.sets.map((set) => set.id).sort()).toEqual(["set-1", "set-2"]);
    // The rest that never ended is not taken for one of 0 seconds, or of 14 hours.
    expect(stored.sets.find((set) => set.id === "set-2")!.rest_taken_s).toBeNull();
  });

  test.each([
    ["Finish it", finishLeftOpen],
    ["Discard", discardLeftOpen],
  ])("%s without signal does nothing: another device may have gone on", async (_, answer) => {
    await begun(1);
    await syncNow();
    const asked = await ask();
    server.offline = true;
    await expect(answer(asked)).rejects.toThrow("network");
    expect((await loadSession(S))!.status).toBe("active");
    server.offline = false;
    await syncNow();
    expect(server.detail(S)!.status).toBe("active");
  });

  test("Finish it is no answer for a workout without a set", async () => {
    await begun(0);
    await expect(finishLeftOpen(await ask())).rejects.toThrow("no set");
    expect((await loadSession(S))!.status).toBe("active");
  });

  test("Discard deletes it here and on the server", async () => {
    await begun(2);
    await syncNow();
    await discardLeftOpen(await ask());
    expect(await loadSession(S)).toBeNull();
    expect(server.detail(S)).toBeUndefined();
  });

  test.each([
    ["Finish it", finishLeftOpen],
    ["Discard", discardLeftOpen],
  ])("%s does nothing if the workout was gone on with since the question", async (_, answer) => {
    const state = await begun(1);
    const asked = await ask();
    await tap(state, NOW + MIN, { type: "REST_SKIP" }, SET(2)); // in another tab

    await expect(answer(asked)).rejects.toThrow(GoneOnWith);
    const kept = (await loadSession(S))!;
    expect(kept.status).toBe("active");
    expect(Object.keys(kept.sets)).toEqual(["set-1", "set-2"]);
  });
});
