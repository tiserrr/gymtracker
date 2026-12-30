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
    const done = await finishLeftOpen(await ask(), NOW);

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

  test("Finish it without signal: sent later", async () => {
    await begun(1);
    server.offline = true;
    await finishLeftOpen(await ask(), NOW);
    expect(await loadSession(S)).toMatchObject({ status: "finished", endedAt: T0 + 5 * MIN });
    server.offline = false;
    await syncNow();
    expect(server.detail(S)!.status).toBe("finished");
  });

  test("Finish it is no answer for a workout without a set", async () => {
    await begun(0);
    await expect(finishLeftOpen(await ask(), NOW)).rejects.toThrow("no set");
    expect((await loadSession(S))!.status).toBe("active");
  });

  test("Discard deletes it here and on the server", async () => {
    await begun(2);
    await syncNow();
    await discardLeftOpen(await ask(), NOW);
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

    await expect(answer(asked, NOW + 2 * MIN)).rejects.toThrow(GoneOnWith);
    const kept = (await loadSession(S))!;
    expect(kept.status).toBe("active");
    expect(Object.keys(kept.sets)).toEqual(["set-1", "set-2"]);
  });
});
