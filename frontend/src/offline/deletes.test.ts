// A workout the user deleted stays deleted, whatever the signal does (offline/marks.ts has the
// states). The server here behaves like the real one: rows by id, and it forgets a deleted id.
import { QueryClient } from "@tanstack/react-query";

import { getQueryClient, ME_KEY, setQueryClient } from "../api/client";
import {
  boardQuery,
  deleteAccount,
  deleteSession,
  overviewQuery,
  signOut,
  todayQuery,
  UnsyncedWork,
  withdrawHealthConsent,
} from "../api/queries";
import { createWorkout, reduce, type WorkoutState } from "../features/workout/workoutMachine";
import {
  findResumable,
  loadWorkout,
  preparedWorkout,
  saveChange,
} from "../features/workout/workoutStore";
import { weightGoal } from "../lib/plates";
import { clearNotices, useNotice } from "../lib/notices";
import { fakeMe, json } from "../test/render";
import { type SessionRow, syncRows } from "../test/syncServer";
import { benchWorkout } from "../test/workoutFixtures";
import { act, renderHook } from "@testing-library/react";
import { ask } from "./asks";
import { clearings } from "./clearings";
import { clearOfflineData, db, rememberUser } from "./db";
import { deletes } from "./marks";
import {
  counts,
  endDelete,
  forgetIfSent,
  inTurn,
  loadSession,
  renameSession,
  saveFetched,
} from "./queue";
import { syncer, type SyncIn } from "./sync";
import { isUnsaved } from "./unsaved";
import { OWNERS_GIVEN } from "./upgrade";

const T0 = Date.UTC(2026, 11, 16, 17, 0, 0); // a Wednesday
const NOW = T0 + 30 * 60_000;
const NO_MARKS = { reps: null, seconds: null, meters: null };
const ID = "s-1";
const OTHER = "s-2";

type Answer = () => Response | Promise<Response>;

const refused = (status: number) => json({ error: { code: "no", detail: null } }, status);
const noAnswer = () => {
  throw new TypeError("Failed to fetch");
};

/** Something a test ends by hand. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

function fakeServer() {
  const server = {
    ...syncRows(),
    me: fakeMe as typeof fakeMe | null,
    offline: false,
    /** "sync s-1" for each workout a sync carried, "delete s-1" for each DELETE, as they came. */
    log: [] as string[],
    /** Answers the next DELETEs and syncs in place of the usual; `store` does the usual. */
    onDelete: [] as ((store: Answer) => Response | Promise<Response>)[],
    onSync: [] as ((store: Answer) => Response | Promise<Response>)[],
    /** How many requests the phone has given up on. */
    givenUp: 0,
  };
  const sync = (body: SyncIn) => json(server.sync(body));
  const remove = (id: string) =>
    server.remove(id) ? new Response(null, { status: 204 }) : refused(404);
  const today = () => {
    const rows = [...server.sessions.values()];
    const done = rows.filter((row) => row.status === "finished").map((row) => row.id);
    return {
      plan_id: "plan-1",
      workouts: [],
      week: [],
      next: null,
      done_this_week: done.length,
      done_sessions: done,
      rotated_from: null,
      active_session_id: rows.find((row) => row.status === "active")?.id ?? null,
    };
  };
  /** Each finished workout is a stack, a plate and 2.5 kg more on the bench. */
  const stacks = () =>
    today().done_sessions.map((session_id) => ({
      session_id,
      date: "2026-12-16",
      workout_name: "Day A",
      blocks: [true],
    }));
  const board = () => ({
    goal: { family: "workouts", slug: null, name: null, next: "10", now: "0", to_go: "10", fraction: 0 },
    nearly: [],
    stacks: stacks(),
    plates: [],
    plates_total: stacks().length,
  });
  const prepare = () => {
    const workouts = stacks().length;
    const left_kg = String(50 + 2.5 * workouts);
    const marks = { ...NO_MARKS, start_kg: "50", left_kg, right_kg: left_kg, sessions: workouts };
    const totals = { workouts, sets: workouts, volume_kg: "0" };
    return { ...benchWorkout({ marks }), stacks: stacks(), totals };
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    const id = path.split("/").pop()!;
    if (path === "/api/v1/sync") {
      const body = JSON.parse(String(init!.body)) as SyncIn;
      const rows = [...body.sessions!.map((s) => s.id), ...body.sets!.map((s) => s.session_id)];
      server.log.push(...[...new Set(rows)].map((of) => `sync ${of}`));
      if (server.offline) return noAnswer();
      const answer = server.onSync.shift();
      return answer ? answer(() => sync(body)) : sync(body);
    }
    if (method === "DELETE" && path.startsWith("/api/v1/sessions/")) {
      server.log.push(`delete ${id}`);
      if (server.offline) return noAnswer();
      init?.signal?.addEventListener("abort", () => (server.givenUp += 1));
      const answer = server.onDelete.shift();
      return answer ? answer(() => remove(id)) : remove(id);
    }
    if (server.offline) return noAnswer();
    if (path === "/api/v1/auth/me") return server.me ? json(server.me) : refused(401);
    if (path === "/api/v1/auth/logout") return new Response(null, { status: 204 });
    if (path === "/api/v1/me" || path === "/api/v1/me/consent/health") {
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/workouts/prepare") return json(prepare());
    if (path === "/api/v1/today") return json(today());
    if (path === "/api/v1/progress/board") return json(board());
    if (path === "/api/v1/progress/overview") {
      const recent_sessions = [...server.sessions.values()].map((row) => ({ id: row.id }));
      return json({ weeks: [], recent_sessions });
    }
    if (path.startsWith("/api/v1/sessions/")) {
      const row = server.sessions.get(id);
      return row ? json({ ...row, sets: [] }) : refused(404);
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  return server;
}

/** The app opened again: nothing in memory but who is signed in. */
function reopen() {
  syncer.reset();
  setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  getQueryClient().setQueryData(ME_KEY, fakeMe);
}

let server: ReturnType<typeof fakeServer>;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = fakeServer();
  reopen();
  await rememberUser(fakeMe as never);
  clearNotices();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

function begun(id = ID): WorkoutState {
  const state = createWorkout({ owner: fakeMe.id, sessionId: id, planId: "plan-1", prepared: benchWorkout() });
  return reduce(state, { type: "START" }, T0);
}
function withSet(state: WorkoutState, setId: string, minute: number): WorkoutState {
  const at = T0 + minute * 60_000;
  return reduce(reduce(state, { type: "SET_DONE", setId }, at), { type: "REST_SKIP" }, at + 1000);
}
const finish = (state: WorkoutState) => reduce(state, { type: "FINISH" }, T0 + 20 * 60_000);

/** A workout with one set, saved here and not sent. */
async function unsent(id = ID) {
  const state = withSet(begun(id), `${id}-a`, 1);
  await saveChange(null, state);
  return state;
}
/** The same, on the server as well. */
async function sent(id = ID) {
  const state = await unsent(id);
  await syncer.syncNow();
  expect(server.sessions.has(id)).toBe(true);
  server.log.length = 0;
  return state;
}
const nothingLeft = async () => {
  expect([...server.sessions.keys()]).toEqual([]);
  expect([...server.sets.keys()]).toEqual([]);
  expect(await loadSession(ID)).toBeNull();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
};

describe("nothing of it is sent from the tap on", () => {
  test("a set logged and a sync asked for while the DELETE's answer is on its way", async () => {
    const state = await sent();
    server.onDelete.push(async (store) => {
      const answer = await store();
      await saveChange(state, withSet(state, "b", 2)).catch(() => undefined);
      void syncer.retryNow();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer;
    });

    await deleteSession(ID);
    await syncer.syncNow();

    expect(server.log).toEqual([`delete ${ID}`]);
    await nothingLeft();
  });

  test("never sent, the sync before failed, and a retry runs while the DELETE is on its way", async () => {
    await saveChange(null, finish(withSet(begun(), "a", 1)));
    server.offline = true;
    await syncer.syncNow();
    server.offline = false;
    server.onSync.push(noAnswer);
    server.onDelete.push(async (store) => {
      const answer = await store();
      void syncer.retryNow();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer;
    });

    await deleteSession(ID);
    await syncer.syncNow();

    await nothingLeft();
  });

  test("a sync under way at the tap: the rest of it goes without the workout, then the DELETE", async () => {
    const state = begun();
    const set = withSet(state, "a", 1).sets["a"]!;
    const many = Array.from({ length: 501 }, (_, i) => ({ ...set, id: `a-${i}` }));
    await saveChange(null, { ...state, sets: Object.fromEntries(many.map((s) => [s.id, s])) });
    await unsent(OTHER);
    const [asked, answer] = [gate(), gate()];
    server.onSync.push(async (store) => {
      asked.open();
      await answer.opened;
      return store();
    });
    const syncing = syncer.syncNow();
    await asked.opened;
    server.log.length = 0;

    const deleting = deleteSession(ID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.log).toEqual([]); // the DELETE waits for that request to end
    answer.open();
    await Promise.all([syncing, deleting]);

    expect(server.log).toContain(`delete ${ID}`);
    expect(server.log).not.toContain(`sync ${ID}`);
    expect([...server.sessions.keys()]).toEqual([OTHER]);
    expect([...server.sets.keys()]).toEqual([`${OTHER}-a`]);
  });

  test("a sync refused as invalid at the tap is halved without the workout", async () => {
    await unsent();
    await unsent(OTHER);
    const [asked, answer] = [gate(), gate()];
    server.onSync.push(async () => {
      asked.open();
      await answer.opened;
      return refused(422);
    });
    const syncing = syncer.syncNow();
    await asked.opened;
    server.log.length = 0;
    const deleting = deleteSession(ID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer.open();
    await Promise.all([syncing, deleting]);

    expect(server.log).not.toContain(`sync ${ID}`);
    expect([...server.sessions.keys()]).toEqual([OTHER]);
  });

  test("a sync this phone gave up on that the server handles after the DELETE", async () => {
    await unsent();
    let handleLate!: Answer;
    server.onSync.push((store) => {
      handleLate = store;
      return noAnswer();
    });
    await syncer.syncNow();

    await deleteSession(ID);
    await handleLate();
    expect(server.sessions.has(ID)).toBe(true); // back on the server, not on the phone
    expect(await deletes()).toMatchObject([{ session: null, sets: [] }]); // nor kept any longer
    expect(await findResumable()).toBeNull();
    const shown = await getQueryClient().fetchQuery(todayQuery);
    expect(shown.active_session_id).toBeNull();

    later(90_000);
    await syncer.syncNow();
    await nothingLeft();
    server.log.length = 0;
    later(90_000);
    await syncer.syncNow();
    expect(server.log).toEqual([]); // once is enough
  });

  test("answered in another tab during this run: the second DELETE still waits its minute", async () => {
    await unsent();
    await unsent(OTHER);
    server.offline = true;
    await deleteSession(ID);
    await deleteSession(OTHER);
    server.offline = false;
    server.log.length = 0;
    server.onDelete.push(async (store) => {
      server.remove(OTHER); // the other tab's DELETE, answered while this one is on its way
      await inTurn(() => endDelete(OTHER, Date.now() + 60_000));
      return store();
    });
    await syncer.retryNow();
    expect(server.log).toEqual([`delete ${ID}`]);

    later(90_000);
    await syncer.syncNow();
    expect(server.log).toEqual([`delete ${ID}`, `delete ${ID}`, `delete ${OTHER}`]);
  });

  test("a refusal of that second DELETE changes nothing: the first was confirmed", async () => {
    await unsent();
    await deleteSession(ID);
    server.onDelete.push(() => refused(409));
    later(90_000);
    await syncer.syncNow();

    expect(server.log).toEqual([`delete ${ID}`, `delete ${ID}`]);
    expect(renderHook(useNotice).result.current).toBeNull();
    await nothingLeft();
    await expect(saveChange(null, begun())).rejects.toThrow();
  });
});

describe("no answer is not a failure", () => {
  test("the DELETE gets no answer, the app is opened again, then it is answered", async () => {
    await sent();
    server.onDelete.push(noAnswer);

    await deleteSession(ID); // nothing went wrong that the user has to know
    expect(server.sessions.has(ID)).toBe(true);
    expect((await counts()).pending).toBe(1);
    reopen();
    expect(await findResumable()).toBeNull();

    await syncer.syncNow();
    expect(server.log).toEqual([`delete ${ID}`, `delete ${ID}`]);
    await nothingLeft();
  });

  test("the server did it and only the answer was lost: 404 the next time is done", async () => {
    await sent();
    server.onDelete.push(async (store) => {
      await store();
      return noAnswer();
    });

    await deleteSession(ID);
    await syncer.syncNow();

    expect(server.log).toEqual([`delete ${ID}`, `delete ${ID}`]);
    await nothingLeft();
  });

  test.each([401, 403, 408, 429, 500, 503])("%i: it is repeated, and others are sent", async (status) => {
    await sent();
    server.onDelete.push(() => refused(status));
    await unsent(OTHER);

    await deleteSession(ID);
    expect(syncer.status()).toMatchObject({ pending: 1, stalled: true });
    expect([...server.sessions.keys()].sort()).toEqual([ID, OTHER]);

    await syncer.syncNow();
    expect([...server.sessions.keys()]).toEqual([OTHER]);
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
    expect(await loadSession(OTHER)).not.toBeNull();
  });

  test("signed out by the server: it waits for the same person to sign in again", async () => {
    await sent();
    server.me = null;
    await deleteSession(ID);
    await syncer.syncNow();
    expect(server.log).toEqual([]);
    expect((await counts()).pending).toBe(1);

    server.me = fakeMe;
    await rememberUser(fakeMe as never);
    await syncer.syncNow();
    await nothingLeft();
  });

  test("an answer that takes long does not hold the user", async () => {
    await sent();
    const [asked, answer] = [gate(), gate()];
    server.onDelete.push(async (store) => {
      asked.open();
      await answer.opened;
      return store();
    });
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let ended = false;
    const deleting = deleteSession(ID).then(() => (ended = true));
    await asked.opened;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await deleting;
    vi.useRealTimers();

    expect((await counts()).pending).toBe(1);
    answer.open();
    await syncer.syncNow();
    await nothingLeft();
  });
});

describe("confirmed, Resume does not come back", () => {
  const activeNow = () => getQueryClient().getQueryData(todayQuery.queryKey)?.active_session_id;

  test("while Today is on screen", async () => {
    await sent();
    await getQueryClient().fetchQuery(todayQuery);
    expect(activeNow()).toBe(ID);
    const seen: unknown[] = [];
    getQueryClient().getQueryCache().subscribe(() => {
      if (seen.at(-1) !== activeNow()) seen.push(activeNow());
    });

    await deleteSession(ID);
    await vi.waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
    expect(seen.slice(seen.indexOf(null))).toEqual([null]);
  });

  test("nor when Today opens without signal afterwards", async () => {
    await sent();
    await getQueryClient().fetchQuery(todayQuery);
    server.onDelete.push(async (store) => {
      const answer = await store();
      server.offline = true;
      return answer;
    });
    await deleteSession(ID);
    reopen();
    expect((await getQueryClient().fetchQuery(todayQuery)).active_session_id).toBeNull();
  });
});

describe("without signal", () => {
  test("it can be deleted, is offered and counted nowhere, and goes with the signal", async () => {
    const client = () => getQueryClient();
    await preparedWorkout("plan-1", "w-a");
    await client().fetchQuery(todayQuery);
    await client().fetchQuery(boardQuery(null));
    server.offline = true;
    await saveChange(null, finish(withSet(begun(), "a", 1)));
    const stacks = async () => (await client().fetchQuery(boardQuery(null))).stacks.length;
    expect((await client().fetchQuery(todayQuery)).done_this_week).toBe(1);
    expect(await stacks()).toBe(1);
    expect((await preparedWorkout("plan-1", "w-a")).stacks).toHaveLength(1);

    await deleteSession(ID);

    for (const again of [() => undefined, reopen]) {
      again();
      expect((await client().fetchQuery(todayQuery)).done_this_week).toBe(0);
      expect(await stacks()).toBe(0);
      expect((await preparedWorkout("plan-1", "w-a")).stacks).toHaveLength(0);
      expect(await findResumable()).toBeNull();
    }
    expect(await counts()).toEqual({ pending: 1, failed: 0 });
    // An answer asked for now is not taken to count it: it was never sent.
    expect((await ask()).sent.has(ID)).toBe(false);

    server.offline = false;
    await unsent(OTHER);
    await syncer.syncNow(); // never sent, so the DELETE is answered with 404
    expect(server.log.filter((line) => line === `sync ${ID}`)).toEqual([]);
    expect([...server.sessions.keys()]).toEqual([OTHER]);
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
  });

  /** One finished workout that every answer kept here counts, and what the phone shows of it. */
  async function counted() {
    await saveChange(null, finish(withSet(begun(), "a", 1)));
    await syncer.syncNow();
    expect(await figures()).toEqual({ ...LISTED, ...COUNTED });
  }
  async function figures() {
    const client = getQueryClient();
    const lift = await preparedWorkout("plan-1", "w-a");
    const shown = await client.fetchQuery(boardQuery({ planId: "plan-1", workoutId: "w-a" }));
    const goal = weightGoal(lift.items[0]!.marks!, lift.items[0]!.exercise!.equipment, "kg")!;
    // Today and Lift say the same "to go".
    expect([shown.goal, ...shown.nearly].map((g) => g.to_go)).toContain(String(goal.toGo));
    return {
      week: (await client.fetchQuery(todayQuery)).done_this_week,
      blocks: shown.stacks.length,
      wall: lift.stacks.length,
      plates: shown.plates_total,
      workouts: lift.totals!.workouts,
      best: lift.items[0]!.marks!.left_kg,
    };
  }
  const LISTED = { week: 1, blocks: 1, wall: 1 };
  const LEFT_OUT = { week: 0, blocks: 0, wall: 0 };
  /** The answers do not say what these would be without it: they stay until the next ones. */
  const COUNTED = { plates: 1, workouts: 1, best: "52.5" };

  test("one the kept answers count leaves the week and the blocks at once, and stays out", async () => {
    await counted();
    server.offline = true;
    await deleteSession(ID);
    expect(await figures()).toEqual({ ...LEFT_OUT, ...COUNTED });
    reopen();
    expect(await figures()).toEqual({ ...LEFT_OUT, ...COUNTED });

    // Confirmed, and the signal is gone again before the next answers.
    server.offline = false;
    server.onDelete.push(async (store) => {
      const answer = await store();
      server.offline = true;
      return answer;
    });
    await syncer.retryNow();
    expect(server.sessions.size).toBe(0);
    expect(await figures()).toEqual({ ...LEFT_OUT, ...COUNTED });
    reopen();
    expect(await figures()).toEqual({ ...LEFT_OUT, ...COUNTED });

    server.offline = false;
    reopen();
    expect(await figures()).toEqual({ ...LEFT_OUT, plates: 0, workouts: 0, best: "50" });
  });

  test("refused, it is back in the week and the blocks", async () => {
    await counted();
    server.offline = true;
    await deleteSession(ID);
    expect(await figures()).toEqual({ ...LEFT_OUT, ...COUNTED });
    server.offline = false;
    server.onDelete.push(() => refused(409));
    await syncer.retryNow();
    server.offline = true;
    expect(await figures()).toEqual({ ...LISTED, ...COUNTED });
  });

  test("made again by another device, its blocks are back with the next figures", async () => {
    await counted();
    const row = server.sessions.get(ID)!;
    await deleteSession(ID);
    expect(await figures()).toMatchObject(LEFT_OUT); // what the delete asked again has come
    server.sync({ sessions: [row], sets: [] });
    reopen();
    const { stacks } = await getQueryClient().fetchQuery(boardQuery(null));
    expect(stacks.map((s) => s.session_id)).toEqual([ID]);
  });

  test("an answer that still has it does not bring it back", async () => {
    await saveChange(null, finish(withSet(begun(), "a", 1)));
    await syncer.syncNow();
    await sent(OTHER);
    server.onDelete.push(noAnswer, noAnswer, noAnswer); // the second tap sends both
    await deleteSession(ID);
    await deleteSession(OTHER);

    const shown = await getQueryClient().fetchQuery(todayQuery);
    expect(shown).toMatchObject({ done_sessions: [], done_this_week: 0, active_session_id: null });
    expect((await getQueryClient().fetchQuery(overviewQuery())).recent_sessions).toEqual([]);
    await expect(loadWorkout(OTHER)).rejects.toThrow();
    await saveFetched(clearings(), begun(OTHER)); // read from the server just before the tap
    expect(await loadSession(OTHER)).toBeNull();
    expect(await findResumable()).toBeNull();
    expect((await counts()).pending).toBe(2); // both deletes still wait
  });

  test("the list of workouts in Progress leaves it out at once", async () => {
    await sent();
    await getQueryClient().fetchQuery(overviewQuery());
    server.offline = true;
    await deleteSession(ID);
    expect(getQueryClient().getQueryData(overviewQuery().queryKey)!.recent_sessions).toEqual([]);
  });
});

describe("a definite refusal", () => {
  test("says so, and the workout is as it was and is sent again", async () => {
    await getQueryClient().fetchQuery(todayQuery);
    server.offline = true;
    const done = finish(withSet(begun(), "a", 1));
    await saveChange(null, done);
    server.offline = false;
    server.onDelete.push(() => refused(409));

    await expect(deleteSession(ID)).rejects.toThrow();
    await syncer.syncNow();

    expect(await loadSession(ID)).toEqual(done);
    expect([...server.sessions.keys()]).toEqual([ID]);
    expect([...server.sets.keys()]).toEqual(["a"]);
    expect(server.log).toEqual([`delete ${ID}`, `sync ${ID}`]);
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
    server.offline = true;
    expect((await getQueryClient().fetchQuery(todayQuery)).done_this_week).toBe(1);
    expect(renderHook(useNotice).result.current).toBeNull(); // the dialog says it
  });

  test("also after a restart: a note says so, and Resume is back", async () => {
    const state = await sent();
    server.offline = true;
    await deleteSession(ID);
    reopen();
    server.offline = false;
    server.onDelete.push(() => refused(409));
    const notice = renderHook(useNotice).result;

    await act(async () => void (await syncer.syncNow()));

    expect(notice.current?.message).toMatch(/could not be deleted/);
    expect(await loadSession(ID)).toEqual(state);
    expect(await findResumable()).toBe(ID);
  });

  test("that cannot be put back, as the storage is full: not called deleted, and tried again", async () => {
    const state = await sent();
    await unsent(OTHER);
    const put = IDBObjectStore.prototype.put;
    let full = true;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (full && this.name === "sessions" && (args[0] as SessionRow).id === ID) {
        throw new DOMException("full", "QuotaExceededError");
      }
      return put.apply(this, args);
    });
    server.onDelete.push(() => refused(409), () => refused(409));

    await expect(deleteSession(ID)).rejects.toThrow();
    await vi.waitFor(async () => expect((await counts()).pending).toBe(1)); // the delete alone
    expect(server.sessions.has(OTHER)).toBe(true);
    expect((await deletes())[0]?.session?.id).toBe(ID); // safe in the mark
    expect(renderHook(useNotice).result.current).toBeNull();

    full = false;
    await syncer.retryNow();
    expect(await loadSession(ID)).toEqual(state);
    expect(await deletes()).toEqual([]);
  });

  test("a set logged meanwhile, say in another screen, is not lost", async () => {
    const state = await sent();
    const next = withSet(state, "b", 2);
    server.onDelete.push(async () => {
      await saveChange(state, next).catch(() => undefined);
      return refused(409);
    });
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await expect(deleteSession(ID)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(5_000);
    await inTurn(async () => undefined);
    vi.useRealTimers();

    expect(await loadSession(ID)).toEqual(next);
    await syncer.syncNow();
    expect([...server.sets.keys()]).toEqual([`${ID}-a`, "b"]);
  });

  test("a workout this phone had let go of is saved whole by its open screen", async () => {
    const state = await sent();
    await forgetIfSent(ID);
    server.onDelete.push(() => refused(409));
    await expect(deleteSession(ID)).rejects.toThrow();

    const next = withSet(state, "b", 2);
    await saveChange(state, next);
    expect(await loadSession(ID)).toEqual(next);
  });

  test("a workout under a new id keeps it", async () => {
    await sent();
    await renameSession(ID, "s-new");
    server.onDelete.push(() => refused(409));
    await expect(deleteSession(ID)).rejects.toThrow();
    expect((await loadSession(ID))?.sessionId).toBe("s-new");

    await syncer.syncNow();
    await deleteSession(ID);
    await syncer.syncNow();
    expect(server.sessions.has("s-new")).toBe(false);
    await expect(saveChange(null, begun())).rejects.toThrow(); // under the old id either
  });
});

describe("changes this phone could not store", () => {
  /** A set whose save failed, as the storage was full. */
  async function held() {
    const state = await sent();
    const next = withSet(state, "b", 2);
    const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await saveChange(state, next).catch(() => undefined);
    full.mockRestore();
    expect(syncer.status().unsaved).toBe(true);
    return next;
  }
  const pause = async () => {
    await vi.advanceTimersByTimeAsync(5_000);
    await inTurn(async () => undefined);
  };

  test("are not tried again, shown or sent while the delete waits", async () => {
    await held();
    server.offline = true;
    await deleteSession(ID);
    expect(syncer.status().unsaved).toBe(false);
    expect(await findResumable()).toBeNull();
    await expect(loadWorkout(ID)).rejects.toThrow();
    await pause();
    await pause();
    expect(await loadSession(ID)).toBeNull();

    server.offline = false;
    await syncer.retryNow(); // the "online" event
    vi.useRealTimers();
    expect(server.log.filter((line) => line.startsWith("sync"))).toEqual([]);
    await nothingLeft();
  });

  test("are let go of once the server has deleted the workout", async () => {
    await held();
    server.offline = true;
    await deleteSession(ID);
    expect(isUnsaved(ID)).toBe(true); // held back: the server may still refuse

    server.offline = false;
    await syncer.retryNow();
    vi.useRealTimers();
    expect(isUnsaved(ID)).toBe(false);
  });

  test("are kept if the delete is refused", async () => {
    const next = await held();
    server.onDelete.push(() => refused(409));
    await expect(deleteSession(ID)).rejects.toThrow();
    expect(await loadWorkout(ID)).toEqual(next);
    await pause();
    vi.useRealTimers();
    expect(await loadSession(ID)).toEqual(next);
  });
});

describe("whose delete it is", () => {
  const deletesSent = () => server.log.filter((line) => line.startsWith("delete"));

  test("signing out asks first, then clears it with everything else", async () => {
    await sent();
    server.onDelete.push(noAnswer, noAnswer);
    await deleteSession(ID);

    const asked = await signOut().catch((error: unknown) => error);
    expect(asked).toBeInstanceOf(UnsyncedWork);
    expect(asked).toMatchObject({ sets: 0, workouts: 0, deletes: 1 });

    server.offline = true;
    await signOut({ discardUnsynced: true });
    expect(await (await db()).getAllKeys("meta")).toEqual([OWNERS_GIVEN]);
    server.offline = false;
    server.log.length = 0;
    await syncer.syncNow();
    expect(server.log).toEqual([]);
  });

  test("signed out during the first of two DELETEs: the second is not sent", async () => {
    await sent();
    await sent(OTHER);
    server.offline = true;
    await deleteSession(ID);
    await deleteSession(OTHER);
    server.offline = false;
    server.log.length = 0;
    server.onDelete.push(async (store) => {
      await clearOfflineData();
      return store();
    });
    await syncer.retryNow();
    expect(deletesSent()).toEqual([`delete ${ID}`]);
  });

  test("someone else signed in on this phone in another tab: nothing is noted for them", async () => {
    await sent();
    await rememberUser({ ...fakeMe, id: "00000000-0000-4000-8000-000000000002" } as never);
    await expect(deleteSession(ID)).rejects.toThrow();
    expect(await deletes()).toEqual([]);
  });

  test("deleting the account clears it", async () => {
    await sent();
    server.onDelete.push(noAnswer);
    await deleteSession(ID);
    await deleteAccount(fakeMe.email);
    expect(await (await db()).getAllKeys("meta")).toEqual([OWNERS_GIVEN]);
  });

  test("another person signs in while it waits: it is never sent for them", async () => {
    await sent();
    server.offline = true;
    await deleteSession(ID);
    server.offline = false;
    server.log.length = 0;

    server.me = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" };
    await syncer.syncNow();
    await syncer.syncNow();
    expect(deletesSent()).toEqual([]);
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
  });

  test("not known who is signed in: it is not sent", async () => {
    await sent();
    server.offline = true;
    await deleteSession(ID);
    server.log.length = 0;
    await syncer.syncNow(); // the question who is signed in gets no answer
    expect(deletesSent()).toEqual([]);
  });

  test("this phone was signed out in another tab: nothing is noted for the next person", async () => {
    await sent();
    await clearOfflineData();
    await expect(deleteSession(ID)).rejects.toThrow();
    expect(await (await db()).getAllKeys("meta")).toEqual([OWNERS_GIVEN]);
    expect(deletesSent()).toEqual([]);
  });

  test("signed out while the DELETE is on its way: its answer writes nothing", async () => {
    await sent();
    server.onDelete.push(async (store) => {
      await clearOfflineData();
      return store();
    });
    await deleteSession(ID).catch(() => undefined);
    await syncer.syncNow();
    const kept = await (await db()).getAllKeys("meta");
    expect(kept.filter((key) => key.startsWith("left:"))).toEqual([]);
  });

  test("consent withdrawn while it waits: no pain score stays in what is kept for a refusal", async () => {
    const state = await sent();
    await saveChange(state, reduce(state, { type: "SET_PAIN", setId: `${ID}-a`, value: 5 }, NOW));
    server.offline = true;
    await deleteSession(ID);
    server.offline = false;
    await withdrawHealthConsent();
    expect(JSON.stringify(await (await db()).getAll("meta"))).not.toMatch(/"pain":\s*\d/);
  });
});

// Last: if it fails, the shared syncer hangs and takes the tests after it along.
test("a DELETE that never ends is given up, others are sent, and it is sent again", async () => {
  await sent();
  await unsent(OTHER);
  const asked = gate();
  server.onDelete.push(() => {
    asked.open();
    return new Promise(() => undefined);
  });
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const deleting = deleteSession(ID);
  await asked.opened;
  await vi.advanceTimersByTimeAsync(10_000);
  vi.useRealTimers();
  await deleting;

  await vi.waitFor(() => expect([...server.sessions.keys()]).toEqual([ID, OTHER]));
  expect(server.givenUp).toBe(1);
  await syncer.retryNow();
  expect([...server.sessions.keys()]).toEqual([OTHER]);
  expect(server.log).not.toContain(`sync ${ID}`);
});
