// A workout belongs to the person who made it, and reaches nobody else (offline/owner.ts). Each
// tab here is the app's real code with a memory of its own; the tabs share this phone's storage
// and the session cookie, as in a browser. Invented data.
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { reduce, type WorkoutState } from "../features/workout/workoutMachine";
import { fakeMe, json } from "../test/render";
import { benchWorkout } from "../test/workoutFixtures";
import { db } from "./db";
import keptOwnerless from "./kept/before-owner.json";
import type { SyncIn } from "./sync";

const A = fakeMe;
const B = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002", email: "kim@example.test" };
const ID = "00000000-0000-4000-8000-0000000000c1";
const THEIRS = "00000000-0000-4000-8000-0000000000c2";
type Person = typeof fakeMe;

/** What /today answers this person: only the plan says whose it is. */
const todayOf = (id: string) => ({
  plan_id: `plan of ${id}`,
  workouts: [],
  week: [],
  next: null,
  done_this_week: 0,
  done_sessions: [],
  rotated_from: null,
  active_session_id: null,
});

const noFigures = {
  goal: { family: "workouts", slug: null, name: null, next: "10", now: "0", to_go: "10", fraction: 0 },
  nearly: [],
  stacks: [],
  plates: [],
  plates_total: 0,
};

/** Something a test ends by hand. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

function fakeServer() {
  const server = {
    /** Who the session cookie belongs to; the tabs share it. */
    cookie: A as Person | null,
    offline: false,
    /** Every sync and DELETE that came: whose session it was, and what it was about. */
    got: [] as { as: string | undefined; about: string[] }[],
    /** Holds up the next answer to this path: worked out when asked, it leaves when `leave` opens. */
    slow: null as { path: string; asked: () => void; leave: Promise<void> } | null,
  };
  const refused = (status: number) => json({ error: { code: "no", detail: null } }, status);
  const answer = (path: string, method: string, body: unknown): Response => {
    if (path === "/api/v1/demo" || path === "/api/v1/auth/email/verify") {
      server.cookie = B;
      return json(B);
    }
    if (path === "/api/v1/auth/logout") {
      server.cookie = null;
      return new Response(null, { status: 204 });
    }
    if (!server.cookie) return refused(401);
    const as = server.cookie.id;
    if (path === "/api/v1/auth/me") return json(server.cookie);
    if (path === "/api/v1/sync") {
      const { sessions = [], sets = [] } = body as SyncIn;
      const about = [...sessions, ...sets].map(({ id }) => id);
      server.got.push({ as, about });
      const has = sessions.map(({ id, status, ended_at }) => ({ id, status, ended_at }));
      return json({ accepted_ids: about, rejected: [], sessions: has });
    }
    if (method === "DELETE") {
      server.got.push({ as, about: [path.split("/").pop()!] });
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/workouts/prepare") return json(benchWorkout());
    if (path.endsWith("/prepared")) return json(benchWorkout());
    if (path === "/api/v1/today") return json(todayOf(as));
    if (path === "/api/v1/progress/board") return json(noFigures);
    if (path === "/api/v1/me/settings") return json({ ...A.settings, units: "lb" });
    return refused(404);
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (server.offline) throw new TypeError("Failed to fetch");
    const path = new URL(String(input), "http://localhost").pathname;
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    const response = answer(path, init?.method ?? "GET", body);
    if (server.slow?.path === path) {
      const { asked, leave } = server.slow;
      server.slow = null;
      asked();
      await leave;
    }
    return response;
  });
  return server;
}

/** The app opened in a new tab (or loaded again), up to the moment it knows who is signed in. */
async function openTab() {
  vi.resetModules();
  const tab = {
    ...(await import("../api/client")),
    ...(await import("../api/queries")),
    ...(await import("../features/workout/workoutStore")),
    ...(await import("./db")),
    ...(await import("./queue")),
    ...(await import("./sync")),
  };
  tab.setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const whoIsIn = () => tab.getQueryClient().fetchQuery({ ...tab.meQuery, staleTime: 0 });
  await whoIsIn();
  return { ...tab, whoIsIn };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

const begin = (tab: Tab, id = ID) => tab.startWorkout(id, "plan-1", benchWorkout());
const log = (state: WorkoutState, setId: string) =>
  reduce(state, { type: "SET_DONE", setId }, Date.now() + 1_000);
/** Save a change; whether this phone took it. */
const save = (tab: Tab, before: WorkoutState, after: WorkoutState) =>
  tab.saveChange(before, after).then(
    () => true,
    () => false,
  );

/** Every write fails and undoes its transaction, as on a full phone. Deleting still works. */
function storageFull() {
  const full = (tx: IDBTransaction): never => {
    tx.abort();
    throw new DOMException("full", "QuotaExceededError");
  };
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  put.mockImplementation(function (this: IDBObjectStore) {
    return full(this.transaction);
  });
  const update = vi.spyOn(IDBCursor.prototype, "update");
  update.mockImplementation(function (this: IDBCursor) {
    return full((this.source as IDBObjectStore).transaction);
  });
  return {
    mockRestore() {
      put.mockRestore();
      update.mockRestore();
    },
  };
}

/** The next answer to this path is worked out when asked, and arrives on `leave`. */
function slowly(path: string) {
  const [asked, leave] = [gate(), gate()];
  server.slow = { path, asked: asked.open, leave: leave.opened };
  return { asked: asked.opened, leave: leave.open };
}

/** Whatever goes on by itself, storage included, has ended. */
async function settled() {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** The pause after which what could not be saved is tried again, and that try. */
async function pause(tab: Tab) {
  await vi.advanceTimersByTimeAsync(5_000);
  await tab.inTurn(async () => undefined);
  await vi.advanceTimersByTimeAsync(0);
}

/** The person signed in in this tab sees, counts and sends nothing of the workout `ID`. */
async function expectNothingOfIt(tab: Tab) {
  expect(await tab.findResumable()).toBeNull();
  await expect(tab.loadWorkout(ID)).rejects.toThrow();
  await tab.syncer.syncNow();
  expect(server.got.filter(({ as }) => as !== A.id)).toEqual([]);
  expect(await tab.counts()).toEqual({ pending: 0, failed: 0 });
  expect(await tab.unsynced()).toEqual({ sets: 0, workouts: 0, deletes: 0 });
}

let server: ReturnType<typeof fakeServer>;
beforeEach(() => {
  // The clock moves by itself; pauses and back-offs only when a test says so.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  server = fakeServer();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("signed out in another tab, with a workout still open in this one", () => {
  const next = {
    "someone else": (tab: Tab) => tab.verifyEmailToken("token"),
    "the demo": (tab: Tab) => tab.startDemo(),
  };
  describe.each(Object.entries(next))("then %s here", (_, signIn) => {
    test("a set saved normally does not reach them", async () => {
      const [one, two] = [await openTab(), await openTab()];
      const state = await begin(one);
      await one.syncer.syncNow();
      await two.signOut();
      expect(await one.whoIsIn()).toBeNull();
      await save(one, state, log(state, "set-1"));

      await signIn(one);
      await expectNothingOfIt(one);
    });

    test("nor one whose save failed first", async () => {
      const [one, two] = [await openTab(), await openTab()];
      const state = await begin(one);
      await one.syncer.syncNow();
      await two.signOut();
      expect(await one.whoIsIn()).toBeNull();
      const full = storageFull();
      expect(await save(one, state, log(state, "set-1"))).toBe(false);
      full.mockRestore();
      await pause(one);

      await signIn(one);
      expect(one.syncer.status().unsaved).toBe(false);
      await expectNothingOfIt(one);
      await pause(one);
      await expectNothingOfIt(one);
    });
  });

  test("one kept in memory is theirs again if they sign in again on this page", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const state = await begin(one);
    await two.signOut({ discardUnsynced: true });
    expect(await save(one, state, log(state, "set-1"))).toBe(false);
    await pause(one); // tried again while nobody is signed in

    server.cookie = A;
    await one.whoIsIn();
    await pause(one);
    expect(Object.keys((await one.loadWorkout(ID)).sets)).toEqual(["set-1"]);
    expect(await (await db()).count("sessions")).toBe(1);
  });

  describe("this tab still shows them", () => {
    const [plan, workout] = ["plan-1", benchWorkout().session_template.workout.id];
    const kept = async () => {
      const store = await db();
      const answers = (await store.getAllKeys("meta")).filter((key) => /^(today|board)$/.test(key));
      return [await store.count("prepared"), answers];
    };

    test("Start does not make their workout the next person's", async () => {
      const [one, two] = [await openTab(), await openTab()];
      const prepared = await one.preparedWorkout(plan, workout);
      await two.signOut();
      await two.startDemo();

      await expect(one.startWorkout(ID, plan, prepared)).rejects.toThrow();
      await expectNothingOfIt(two);
    });

    test.each(["only signed out", "someone else signed in"])(
      "%s: what they asked for before is not kept",
      async (then) => {
        const [one, two] = [await openTab(), await openTab()];
        const today = slowly("/api/v1/today");
        const askingToday = one.getQueryClient().fetchQuery(one.todayQuery);
        await today.asked;
        const board = slowly("/api/v1/progress/board");
        const askingBoard = one.getQueryClient().fetchQuery(one.boardQuery(null));
        await board.asked;
        const prepare = slowly("/api/v1/workouts/prepare");
        const preparing = one.preparedWorkout(plan, workout);
        const asking = Promise.allSettled([askingToday, askingBoard, preparing]);
        await prepare.asked;
        await two.signOut();
        if (then !== "only signed out") await two.startDemo();
        today.leave();
        board.leave();
        prepare.leave();
        await asking;

        expect(await kept()).toEqual([0, []]);
      },
    );

    test("a workout finished there is not counted in what the next person keeps", async () => {
      const [one, two] = [await openTab(), await openTab()];
      const first = await begin(one);
      const state = log(first, "set-1");
      const finished = reduce(state, { type: "FINISH" }, Date.now() + 9_000);
      await two.signOut({ discardUnsynced: true });
      await two.startDemo();
      await two.preparedWorkout(plan, workout);
      await two.getQueryClient().fetchQuery(two.todayQuery);
      await one.foldSaved(state, state, finished, false).catch(() => undefined); // its save just worked

      expect(await two.foldedIds()).toEqual([]);
      expect(await two.getMeta("today")).toMatchObject({ finished: {} });
    });
  });

  test("a set logged before this tab knows is not kept for whoever comes next", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const state = await begin(one);
    await one.syncer.syncNow();
    await two.signOut();
    await save(one, state, log(state, "set-1")); // still shows it, and A

    await two.startDemo();
    await expectNothingOfIt(two);
    await pause(one);
    await expectNothingOfIt(two);
  });

  test("someone else signed in there: a set logged here is not stored for them", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const state = await begin(one);
    await two.whoIsIn();
    await two.syncer.syncNow();
    await two.signOut();
    await two.startDemo();

    expect(await save(one, state, log(state, "set-1"))).toBe(false);
    await expectNothingOfIt(two);
    await one.whoIsIn();
    await expectNothingOfIt(one);
  });
});

describe("the session expired with sets that were not sent", () => {
  /** A workout with one set, on this phone only, and nobody signed in any more. */
  async function expired() {
    const tab = await openTab();
    const first = await begin(tab);
    const state = log(first, "set-1");
    await save(tab, first, state);
    server.cookie = null;
    return { tab, state };
  }

  test("signed in again, they are here and are sent, also one tapped as the tab learns it", async () => {
    const { tab, state } = await expired();
    expect(await tab.whoIsIn()).toBeNull();
    expect(await save(tab, state, log(reduce(state, { type: "REST_SKIP" }, Date.now()), "set-2"))).toBe(true);

    server.cookie = A;
    const again = await openTab();
    expect(await again.findResumable()).toBe(ID);
    expect(Object.keys((await again.loadWorkout(ID)).sets)).toEqual(["set-1", "set-2"]);
    await again.syncer.syncNow();
    expect(server.got).toEqual([{ as: A.id, about: [ID, "set-1", "set-2"] }]);
  });

  test("also one only held in memory, while the page stays", async () => {
    const { tab, state } = await expired();
    expect(await tab.whoIsIn()).toBeNull();
    const full = storageFull();
    await save(tab, state, log(reduce(state, { type: "REST_SKIP" }, Date.now()), "set-2"));
    full.mockRestore();

    server.cookie = A;
    await tab.whoIsIn();
    expect(Object.keys((await tab.loadWorkout(ID)).sets)).toEqual(["set-1", "set-2"]);
    await pause(tab);
    await tab.syncer.syncNow();
    expect(server.got.at(-1)).toEqual({ as: A.id, about: [ID, "set-1", "set-2"] });
  });

  test("someone else signs in: they never see or send them", async () => {
    await expired();
    server.cookie = B;
    const theirs = await openTab();
    await expectNothingOfIt(theirs);
    expect(await (await theirs.db()).count("sets")).toBe(0); // A's sets are gone
  });
});

test("without signal: open, start, log, load again and finish; it is sent as theirs later", async () => {
  await openTab();
  server.offline = true;
  const tab = await openTab();
  const first = await begin(tab);
  const state = log(first, "set-1");
  expect(await save(tab, first, state)).toBe(true);

  const again = await openTab();
  expect(await again.findResumable()).toBe(ID);
  const open = await again.loadWorkout(ID);
  expect(await save(again, open, reduce(open, { type: "FINISH" }, Date.now() + 9_000))).toBe(true);
  server.offline = false;
  await again.syncer.syncNow();
  expect(server.got).toEqual([{ as: A.id, about: [ID, "set-1"] }]);
});

describe("an answer to who is signed in that comes late", () => {
  /** The next /auth/me answers with who is signed in now, once `leave` opens. */
  function slowMe() {
    const [asked, leave] = [gate(), gate()];
    server.slow = { path: "/api/v1/auth/me", asked: asked.open, leave: leave.opened };
    return { asked: asked.opened, leave: leave.open };
  }
  const shown = (tab: Tab) => tab.getQueryClient().getQueryData<Person | null>(tab.ME_KEY)?.id;

  const askers = {
    "before a sync": async (tab: Tab) => {
      await begin(tab);
      return () => tab.syncer.syncNow();
    },
    "by a screen": async (tab: Tab) => () => tab.whoIsIn(),
    "for a write without a token": async (tab: Tab) => {
      tab.getQueryClient().setQueryData(tab.ME_KEY, { ...A, csrf_token: "" });
      return () => tab.createPlan({} as never).catch(() => undefined);
    },
  };
  describe.each(Object.entries(askers))("asked %s", (name, prepare) => {
    // `createPlan` reads the plans first.
    beforeEach(() => {
      if (!name.startsWith("for a write")) return;
      const fetched = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
        input === "/api/v1/plans" && !init?.body ? json([]) : fetched(input, init),
      );
    });

    test("signed out meanwhile: this phone stays nobody's", async () => {
      const tab = await openTab();
      const ask = await prepare(tab);
      const me = slowMe();
      const asking = ask().catch(() => undefined);
      await me.asked;
      await tab.signOut({ discardUnsynced: true });
      me.leave();
      await asking;
      await settled(); // leaving cancels the question, not what comes after its answer

      expect(await tab.rememberedUser()).toBeUndefined();
      expect(shown(tab)).toBeUndefined();
    });

    test.each(["this tab", "another tab"])(
      "someone else signed in meanwhile in %s: their set stays",
      async (where) => {
        const [tab, other] = [await openTab(), await openTab()];
        const theirTab = where === "this tab" ? tab : other;
        const ask = await prepare(tab);
        const me = slowMe();
        const asking = ask().catch(() => undefined);
        await me.asked;
        await theirTab.signOut({ discardUnsynced: true });
        await theirTab.startDemo();
        const first = await begin(theirTab, THEIRS);
        await save(theirTab, first, log(first, "set-b"));
        me.leave();
        await asking;
        await settled();

        expect((await tab.rememberedUser())?.id).toBe(B.id);
        expect(shown(theirTab)).toBe(B.id);
        expect(Object.keys((await theirTab.loadWorkout(THEIRS)).sets)).toEqual(["set-b"]);
      },
    );
  });

  test("asked twice at once as someone else has signed in: both answers are taken", async () => {
    const tab = await openTab();
    await begin(tab);
    server.cookie = B; // the app opens on their session, with A's workout still to send
    const me = slowMe();
    const screen = tab.whoIsIn();
    await me.asked;
    await tab.syncer.syncNow();
    me.leave();
    expect((await screen)?.id).toBe(B.id);
    await expectNothingOfIt(tab);
  });

  test("settings saved as someone else signs in in another tab leave their set alone", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    const settings = slowly("/api/v1/me/settings");
    const saving = tab.saveSettings({} as never).catch(() => undefined);
    await settings.asked;
    await other.signOut({ discardUnsynced: true });
    await other.startDemo();
    await begin(other, THEIRS);
    settings.leave();
    await saving;

    expect((await other.rememberedUser())?.id).toBe(B.id);
    expect(await other.loadSession(THEIRS)).not.toBeNull();
  });

  test("settings saved for the one before are not put on whoever signed in meanwhile", async () => {
    const tab = await openTab();
    const [asked, leave] = [gate(), gate()];
    server.slow = { path: "/api/v1/me/settings", asked: asked.open, leave: leave.opened };
    const saving = tab.saveSettings({} as never).catch(() => undefined);
    await asked.opened;
    await tab.signOut({ discardUnsynced: true });
    await tab.startDemo();
    leave.open();
    await saving;

    expect((await tab.rememberedUser())?.settings.units).toBe("kg");
    expect(tab.getQueryClient().getQueryData<Person>(tab.ME_KEY)?.settings.units).toBe("kg");
  });
});

describe("a write whose sender has changed", () => {
  test("does not go with the token of whoever is signed in now", async () => {
    const tab = await openTab();
    tab.getQueryClient().setQueryData(tab.ME_KEY, { ...A, csrf_token: "" });
    server.cookie = B;
    const sent = vi.spyOn(globalThis, "fetch");
    await tab.api("/api/v1/me/settings", { method: "PUT", json: {} });
    const headers = sent.mock.calls.at(-1)![1]!.headers as Headers;
    expect(headers.get("X-CSRF-Token")).toBeNull();
  });
});

describe("a sync under way when the person changes", () => {
  /** A sync of 501 sets, which take two requests, with the first one under way. */
  async function firstOfTwo(tab: Tab) {
    const first = await begin(tab);
    const set = log(first, "x").sets.x!;
    const ids = Array.from({ length: 501 }, (_, i) => `set-${i}`);
    const sets = Object.fromEntries(ids.map((id) => [id, { ...set, id }]));
    await save(tab, first, { ...first, sets });
    const [asked, leave] = [gate(), gate()];
    server.slow = { path: "/api/v1/sync", asked: asked.open, leave: leave.opened };
    const run = tab.syncer.syncNow();
    await asked.opened;
    return async () => {
      leave.open();
      await run;
    };
  }
  const requests = () => server.got.map(({ as, about }) => [as, about.length]);

  test.each(["this tab", "another tab"])("in %s: its next batch is not sent", async (where) => {
    const [tab, other] = [await openTab(), await openTab()];
    const end = await firstOfTwo(tab);
    const theirTab = where === "this tab" ? tab : other;
    await theirTab.signOut({ discardUnsynced: true });
    await theirTab.startDemo();
    await end();

    expect(requests()).toEqual([[A.id, 501]]);
    expect(tab.syncer.status().stalled).toBe(false);
  });

  test("the next person's set, logged meanwhile, goes as it stops and not after a pause", async () => {
    const tab = await openTab();
    const end = await firstOfTwo(tab);
    await tab.signOut({ discardUnsynced: true });
    await tab.startDemo();
    await begin(tab, THEIRS);
    const theirs = tab.syncer.syncNow();
    await end();
    await theirs;

    expect(requests()).toEqual([[A.id, 501], [B.id, 1]]);
  });

  test("signed out anyway, and in again: what they gave up is not sent", async () => {
    const tab = await openTab();
    const end = await firstOfTwo(tab);
    await tab.signOut({ discardUnsynced: true });
    server.cookie = A;
    await tab.whoIsIn();
    await end();

    expect(requests()).toEqual([[A.id, 501]]);
  });

  test("nor its next delete", async () => {
    const tab = await openTab();
    for (const id of ["s-1", "s-2"]) await begin(tab, id);
    await tab.syncer.syncNow();
    server.got.length = 0;
    server.offline = true;
    for (const id of ["s-1", "s-2"]) await tab.deleteSession(id);
    server.offline = false;
    const [asked, leave] = [gate(), gate()];
    server.slow = { path: "/api/v1/sessions/s-1", asked: asked.open, leave: leave.opened };
    const run = tab.syncer.syncNow();
    await asked.opened;
    await tab.signOut({ discardUnsynced: true });
    await tab.startDemo();
    leave.open();
    await run;

    expect(server.got).toEqual([{ as: A.id, about: ["s-1"] }]);
  });
});

// `kept/before-owner.json` is a workout with one set, not sent, as the version before owners wrote
// them to IndexedDB, record for record.
describe("after an update from a version that did not note whose a workout is", () => {
  /** The phone as that version left it: `me` is who it remembers. */
  async function oldPhone(me: Person | null) {
    const store = await db();
    await store.clear("meta"); // also the note that the owners were given
    if (me) await store.put("meta", { ...me, csrf_token: "" }, "me");
    await putOwnerless();
  }
  async function putOwnerless() {
    const store = await db();
    for (const record of keptOwnerless.sessions) await store.put("sessions", record as never);
    for (const record of keptOwnerless.sets) await store.put("sets", record as never);
  }
  const SET = keptOwnerless.sets[0]!.id;
  const onThePhone = async () => (await (await db()).getAllKeys("sets")).includes(SET);

  test("it belongs to who this phone remembers, also when it opens without signal", async () => {
    await oldPhone(A);
    server.offline = true;
    const tab = await openTab();
    expect(await tab.findResumable()).toBe(ID);
    expect(Object.keys((await tab.loadWorkout(ID)).sets)).toEqual([SET]);
    server.offline = false;
    await tab.syncer.syncNow();
    expect(server.got).toEqual([{ as: A.id, about: [ID, SET] }]);
  });

  test("with nobody remembered it stays, unsent, and is nobody's: not whoever signs in", async () => {
    await oldPhone(null);
    await expectNothingToShow(await openTab()); // A signs in
    await expectNothingToShow(await openTab()); // and opens the app again
    expect(await onThePhone()).toBe(true);

    server.cookie = B;
    await expectNothingToShow(await openTab());
    expect(await onThePhone()).toBe(true);
  });

  test("nor is it of a phone where nobody is signed in", async () => {
    await oldPhone(null);
    server.cookie = null;
    const tab = await openTab();
    expect(await tab.findResumable()).toBeNull();
    expect(await tab.counts()).toEqual({ pending: 0, failed: 0 });
  });

  test("one that appears after it was done is not given to whoever is still signed in", async () => {
    await oldPhone(A);
    await openTab();
    await putOwnerless();
    await expectNothingToShow(await openTab());
  });

  test("a set an old tab adds to a workout that has its owner is its workout's, and is sent", async () => {
    const tab = await openTab();
    const first = await begin(tab);
    await save(tab, first, log(first, "set-1"));
    const store = await db();
    const { id, sessionId, set, synced, failed, renamed } = (await store.get("sets", "set-1"))!;
    await store.put("sets", { id, sessionId, set, synced, failed, renamed }); // all it wrote

    expect(await tab.counts()).toEqual({ pending: 2, failed: 0 });
    await tab.syncer.syncNow();
    expect(server.got).toEqual([{ as: A.id, about: [ID, "set-1"] }]);
  });

  test("one that appears later is not given to anyone", async () => {
    await oldPhone(A);
    const tab = await openTab();
    await tab.syncer.syncNow();
    await tab.signOut();
    server.got.length = 0;
    await putOwnerless(); // say, by a tab that still runs the old version

    server.cookie = B;
    await expectNothingToShow(await openTab());
    await expectNothingToShow(await openTab());
    expect(await onThePhone()).toBe(true);
  });

  test("the phone too full to note it: nothing is lost, and the next start does it", async () => {
    await oldPhone(A);
    const full = storageFull();
    server.offline = true; // or remembering who is signed in fails first
    await openTab();
    full.mockRestore();
    expect(await onThePhone()).toBe(true);
    expect(await (await openTab()).findResumable()).toBe(ID);
  });

  test("the phone too full to note it, then someone else signs in: it is not theirs", async () => {
    await oldPhone(A);
    const full = storageFull();
    server.offline = true;
    const tab = await openTab();
    full.mockRestore();
    server.offline = false;
    await tab.startDemo();
    await expectNothingToShow(await openTab());
  });

  async function expectNothingToShow(tab: Tab) {
    await expectNothingOfIt(tab);
    expect(server.got).toEqual([]);
  }
});

describe("the month card of Today, closed by one person", () => {
  const seen = async (person: Person) =>
    (await import("../features/progress/monthSeen")).isMonthSeen(person.id, "2026-11");
  const close = async (person: Person) =>
    (await import("../features/progress/monthSeen")).markMonthSeen(person.id, "2026-11");

  test("signing out leaves nothing of it on the device", async () => {
    const tab = await openTab();
    await close(A);
    expect(await seen(A)).toBe(true);
    await tab.signOut();
    expect(localStorage).toHaveLength(0);
    expect(await seen(A)).toBe(false);
    await tab.startDemo();
    expect(await seen(B)).toBe(false);
  });

  test("another person signing in without a sign-out does not find it closed", async () => {
    await openTab();
    await close(A);
    server.cookie = B; // the session of the first one ended
    await openTab();
    expect(localStorage).toHaveLength(0);
    expect(await seen(B)).toBe(false);
  });

  test("a tab still showing the first person does not close it for the second", async () => {
    const [, two] = [await openTab(), await openTab()];
    await two.signOut();
    await two.startDemo();
    await close(A); // pressed in the first tab, which has not heard of it
    expect(await seen(B)).toBe(false);
    await close(B);
    expect(await seen(B)).toBe(true);
  });

  test("where the device refuses to store it, it is forgotten all the same", async () => {
    const tab = await openTab();
    const refuse = () => {
      throw new Error("refused");
    };
    const spies = (["getItem", "setItem", "removeItem"] as const).map((name) =>
      vi.spyOn(Storage.prototype, name).mockImplementation(refuse),
    );
    await close(A);
    expect(await seen(A)).toBe(true);
    expect(await seen(B)).toBe(false);
    await tab.signOut();
    expect(await seen(A)).toBe(false);
    for (const spy of spies) spy.mockRestore();
  });
});

test("someone found to be signed in is asked Today for their own date", async () => {
  const inZone = (person: Person, timezone: string) =>
    ({ ...person, settings: { ...person.settings, timezone } }) as Person;
  server.cookie = inZone(A, "Pacific/Pago_Pago");
  const tab = await openTab();
  const onScreen = new QueryObserver(tab.getQueryClient(), tab.todayQuery).subscribe(() => {});
  await settled();
  server.cookie = inZone(B, "Pacific/Kiritimati"); // 25 hours ahead: never the same date
  await tab.whoIsIn();
  await settled();
  onScreen();

  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(Date.now());
  expect(await tab.getMeta("today")).toMatchObject({ date });
});

describe("with the phone's storage full", () => {
  test("withdrawing consent still removes last time's pain", async () => {
    const tab = await openTab();
    const { id } = benchWorkout().session_template.workout;
    await tab.preparedWorkout("plan-1", id);
    const full = storageFull();
    await tab.withdrawHealthConsent().catch(() => undefined);
    full.mockRestore();

    expect(await (await db()).count("prepared")).toBe(0);
  });

  test.each(["signing out", "deleting the account"])("%s still empties it", async (how) => {
    const tab = await openTab();
    await begin(tab);
    await tab.syncer.syncNow();
    const full = storageFull();
    await (how === "signing out" ? tab.signOut() : tab.deleteAccount(A.email));
    full.mockRestore();

    expect(await tab.rememberedUser()).toBeUndefined();
    expect(await (await db()).count("sessions")).toBe(0);
  });

  test("someone else who cannot be remembered takes nothing that was not saved", async () => {
    const tab = await openTab();
    const first = await begin(tab);
    const full = storageFull();
    await save(tab, first, log(first, "set-1"));
    await tab.startDemo().catch(() => undefined);
    full.mockRestore();

    expect((await tab.rememberedUser())?.id).toBe(A.id);
    expect(Object.keys((await tab.loadWorkout(ID)).sets)).toEqual(["set-1"]);
  });
});
