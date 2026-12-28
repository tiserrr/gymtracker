// What happens to this device's offline data around signing in and out, consent and deletion.
import { QueryClient } from "@tanstack/react-query";

import { createWorkout, reduce } from "../features/workout/workoutMachine";
import { saveChange } from "../features/workout/workoutStore";
import { ask } from "../offline/asks";
import { cachedPrepared, cachePrepared, db, rememberedUser, rememberUser } from "../offline/db";
import { counts, inTurn, loadSession, saveSession, saveSet } from "../offline/queue";
import { syncer } from "../offline/sync";
import { setMeta } from "../test/meta";
import { fakeMe, json, onItsWay, stubFetch } from "../test/render";
import { taken } from "../test/syncServer";
import { benchWorkout } from "../test/workoutFixtures";
import { ApiErrorClass, ME_KEY, setQueryClient } from "./client";
import { planQueue } from "./planQueues";
import { platesQuery, wallQuery } from "./progress";
import {
  boardQuery,
  deleteAccount,
  deletePlan,
  deleteSession,
  type ExerciseProgress,
  exerciseProgressQuery,
  meQuery,
  prepareQuery,
  saveSettings,
  type SettingsIn,
  signOut,
  todayQuery,
  UnsyncedWork,
  withdrawHealthConsent,
} from "./queries";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
/** Over the request limit: the server is there, but does not answer the question now. */
const limited = () => json({ error: { code: "rate_limited", detail: null } }, 429);

const offline = () => {
  throw new TypeError("Failed to fetch");
};

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
});

/** Last time's sets with a pain score, as `prepare` answers for a user with consent. */
function preparedWithPain() {
  const workout = benchWorkout();
  const item = workout.items[0]!;
  item.last = { ...item.last!, sets: item.last!.sets.map((s) => ({ ...s, pain: 5 })) };
  item.suggestion = { ...item.suggestion, reason: "hold_pain" }; // held because of pain
  return workout;
}

/** An exercise's progress as cached by its page: a point and a set with a pain score. */
function progressWithPain(): ExerciseProgress {
  return {
    measure: "weight_reps",
    unilateral: false,
    points: [
      {
        session_id: "s-1",
        date: "2026-12-07",
        side: null,
        heaviest_kg: "60.000",
        e1rm_kg: "76.000",
        volume_kg: "480.000",
        best_reps: 8,
        best_time_s: null,
        best_distance_m: null,
        max_pain: 5,
        records: [],
      },
    ],
    records: { heaviest: null, e1rm: null, volume: null },
    rep_bests: [],
    goal: null,
    pace_weeks: null,
    held: null,
    results: [],
    records_count: 0,
    best: null,
    has_plate: false,
    sessions: [
      {
        session_id: "s-1",
        date: "2026-12-07",
        record: false,
        e1rm_kg: null,
        heaviest_kg: null,
        best: false,
        sets: [
          {
            set_index: 0,
            side: null,
            weight_kg: "60.000",
            reps: 8,
            duration_s: null,
            distance_m: null,
            pain: 5,
            completed_at: "2026-12-07T18:05:00Z",
          },
        ],
      },
    ],
  };
}

async function workoutWithPain() {
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: preparedWithPain() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  state = reduce(state, { type: "SET_PAIN", setId: "set-1", value: 4 }, T0 + 40_000);
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
  await cachePrepared("plan-1", "w-a", preparedWithPain(), await ask());
}

/** Every value stored in IndexedDB, as text. */
async function everythingStored(): Promise<string> {
  const store = await db();
  const names = ["prepared", "sessions", "sets", "meta"] as const;
  const all = await Promise.all(names.map((name) => store.getAll(name)));
  return JSON.stringify(all);
}

test("without signal, the app still knows who is signed in, but keeps no token", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  await client.fetchQuery(meQuery);
  expect((await rememberedUser())?.csrf_token).toBe("");

  const later = new QueryClient();
  setQueryClient(later);
  stubFetch({ "GET /api/v1/auth/me": offline });
  const me = await later.fetchQuery(meQuery);
  expect(me).toMatchObject({ id: fakeMe.id, email: fakeMe.email, csrf_token: "" });
});

test("opened without signal, then someone else is signed in: nothing asked before is shown", async () => {
  stubFetch({ "GET /api/v1/auth/me": offline });
  await client.fetchQuery(meQuery);
  client.setQueryData(["progress", "trained"], ["of the one before"]);
  const queue = { forget: vi.fn() };
  planQueue(client, "plan-1", () => queue);

  stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, id: "someone-else" }) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  expect(client.getQueryData(["progress", "trained"])).toBeUndefined();
  expect(queue.forget).toHaveBeenCalled();
  expect(planQueue(client, "plan-1", () => ({ forget: () => {} }))).not.toBe(queue);
});

test("another user signing in on this device clears the previous user's data", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  await client.fetchQuery(meQuery);
  await workoutWithPain();

  stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, id: "someone-else" }) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  expect(await loadSession("s-1")).toBeNull();
});

test("without signal, Today answers with what it said earlier the same day", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  const today = {
    plan_id: "plan-1",
    workouts: [],
    week: [],
    next: null,
    done_this_week: 2,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
  };
  stubFetch({ "GET /api/v1/today": () => json(today) });
  await client.fetchQuery(todayQuery);

  stubFetch({ "GET /api/v1/today": offline });
  expect(await client.fetchQuery({ ...todayQuery, staleTime: 0 })).toEqual(today);
});

test("over the request limit, the app opens from what this phone has, as without signal", async () => {
  const today = { plan_id: "plan-1", workouts: [], week: [], next: null, done_sessions: [] };
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe), "GET /api/v1/today": () => json(today) });
  await client.fetchQuery(meQuery);
  await client.fetchQuery(todayQuery);

  const later = new QueryClient();
  setQueryClient(later);
  stubFetch({ "GET /api/v1/auth/me": limited, "GET /api/v1/today": limited });

  expect(await later.fetchQuery(meQuery)).toMatchObject({ id: fakeMe.id, csrf_token: "" });
  expect(await later.fetchQuery(todayQuery)).toMatchObject({ plan_id: "plan-1" });
});

test("without signal, a Today answer kept by an older version still opens", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" }).format(new Date());
  const old = { plan_id: "plan-1", workouts: [], active_session_id: null };
  await setMeta("today", { date, today: old });

  stubFetch({ "GET /api/v1/today": offline });
  expect(await client.fetchQuery({ ...todayQuery, staleTime: 0 })).toEqual({
    ...old,
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
  });
});

test("signing out refuses while sets have not reached the server", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await workoutWithPain();
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": offline, // the last try to sync fails
    "POST /api/v1/sync": offline,
  });

  const refused = await signOut().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(UnsyncedWork);
  expect(refused).toMatchObject({ sets: 1 });
  expect(await loadSession("s-1")).not.toBeNull();
  expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain("/api/v1/auth/logout");
});

test("signing out anyway clears everything this device holds", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await workoutWithPain();
  stubFetch({
    "GET /api/v1/auth/me": offline,
    "POST /api/v1/sync": offline,
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
  });

  await signOut({ discardUnsynced: true });
  expect(await loadSession("s-1")).toBeNull();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
  expect(await rememberedUser()).toBeUndefined();
});

test("signing out anyway does not try to send once more", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await workoutWithPain();
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": offline,
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
  });

  await signOut({ discardUnsynced: true });
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/v1/auth/logout"]);
});

test("signing out sends what waits first, when it can", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await workoutWithPain();
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () => json(taken("s-1", "active", "set-1")),
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
  });

  await signOut();
  const paths = fetchMock.mock.calls.map(([url]) => String(url));
  expect(paths).toEqual(["/api/v1/auth/me", "/api/v1/sync", "/api/v1/auth/logout"]);
});

test("withdrawing health consent removes pain scores from this device", async () => {
  client.setQueryData(ME_KEY, { ...fakeMe, health_consent: true });
  await workoutWithPain();
  stubFetch({
    "DELETE /api/v1/me/consent/health": () => new Response(null, { status: 204 }),
    "GET /api/v1/auth/me": () => json(fakeMe),
  });

  client.setQueryData(prepareQuery("plan-1", "w-a").queryKey, preparedWithPain());
  client.setQueryData(exerciseProgressQuery("barbell_squat").queryKey, progressWithPain());

  await withdrawHealthConsent();
  expect((await loadSession("s-1"))!.sets["set-1"]!.pain).toBeNull();
  const stored = await everythingStored();
  expect(stored).not.toMatch(/"(pain|max_pain|last_max_pain)":\s*\d/);
  expect(stored).not.toContain("hold_pain");
  expect(client.getQueryData(prepareQuery("plan-1", "w-a").queryKey)).toBeUndefined();
  expect(client.getQueryData(exerciseProgressQuery("barbell_squat").queryKey)).toBeUndefined();
});

test.each(["no answer", "a server error"])(
  "withdrawn consent is known here at once, also with %s to who is signed in",
  async (how) => {
    client.setQueryData(ME_KEY, { ...fakeMe, health_consent: true });
    await rememberUser({ ...fakeMe, health_consent: true });
    stubFetch({
      "DELETE /api/v1/me/consent/health": () => new Response(null, { status: 204 }),
      "GET /api/v1/auth/me": how === "no answer" ? offline : () => json({}, 503),
    });

    await withdrawHealthConsent().catch(() => undefined);
    expect((await rememberedUser())?.health_consent).toBe(false);
    expect(client.getQueryData(ME_KEY)).toMatchObject({ health_consent: false });
  },
);

test("deleting the account clears everything this device holds", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await workoutWithPain();
  client.setQueryData(exerciseProgressQuery("barbell_squat").queryKey, progressWithPain());
  stubFetch({ "DELETE /api/v1/me": () => new Response(null, { status: 204 }) });

  await deleteAccount(fakeMe.email);
  expect(await loadSession("s-1")).toBeNull();
  expect(client.getQueryData(exerciseProgressQuery("barbell_squat").queryKey)).toBeUndefined();
  expect(client.getQueryData(ME_KEY)).toBeNull();
});

test("a workout finished offline, with no set waiting, still asks before signing out", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-2", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "FINISH" }, T0 + 60_000);
  await saveSession(state);
  stubFetch({ "GET /api/v1/auth/me": offline, "POST /api/v1/sync": offline });

  const refused = await signOut().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(UnsyncedWork);
  expect(refused).toMatchObject({ sets: 0, workouts: 1 });
});

test("offline with nothing waiting, signing out still signs this device out", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await cachePrepared("plan-1", "w-a", benchWorkout(), await ask());
  stubFetch({ "POST /api/v1/auth/logout": offline });

  await signOut();
  expect(await everythingStored()).toBe("[[],[],[],[true]]");
  expect(client.getQueryData(ME_KEY)).toBeNull();
});

test("a server error on sign-out is reported, and this device is still cleared", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  await cachePrepared("plan-1", "w-a", benchWorkout(), await ask());
  stubFetch({
    "POST /api/v1/auth/logout": () =>
      new Response(JSON.stringify({ error: { code: "internal", detail: "boom" } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
  });

  const failed = await signOut().catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(ApiErrorClass);
  expect(await everythingStored()).toBe("[[],[],[],[true]]");
});

test("a deleted workout leaves this device too, so a later sync cannot bring it back", async () => {
  await rememberUser(fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
  const order: string[] = [];
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () => {
      order.push("sync");
      return json(taken("s-1", "active", "set-1"));
    },
    "DELETE /api/v1/sessions/s-1": () => {
      order.push("delete");
      return new Response(null, { status: 204 });
    },
  });

  await deleteSession("s-1");

  expect(order).toEqual(["delete"]); // what waited is not sent any more
  expect(await loadSession("s-1")).toBeNull();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

test("a set logged while the server is asked to delete its workout is refused, not sent", async () => {
  await rememberUser(fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  await saveChange(null, state);
  const late = onItsWay(null);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () => json(taken("s-1", "active")),
    "DELETE /api/v1/sessions/s-1": late.answer,
  });

  const deleting = deleteSession("s-1");
  await late.asked;
  const next = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  await expect(saveChange(state, next)).rejects.toThrow();
  expect((await counts()).pending).toBe(1); // the delete itself
  late.arrive();
  await deleting;

  expect(await loadSession("s-1")).toBeNull();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
});

/** A job the storage is busy with; `go` ends it. What is asked for meanwhile waits behind it. */
async function busyTurn() {
  let go!: () => void;
  const busy = new Promise<void>((resolve) => (go = resolve));
  void inTurn(() => busy);
  return go;
}
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 50));

test("a save just behind the user's delete is neither stored nor counted, and not called unsaved", async () => {
  await rememberUser(fakeMe);
  await cachePrepared("plan-1", "w-a", benchWorkout(), await ask());
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  await saveChange(null, state);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () => json(taken("s-1", "active", "set-1")),
    "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
  });

  const go = await busyTurn();
  const deleting = deleteSession("s-1");
  await aMoment(); // the delete now waits for its turn
  const finished = reduce(state, { type: "FINISH" }, T0 + 60_000);
  const saving = saveChange(state, finished).catch(() => undefined);
  go();
  await Promise.all([deleting, saving]);

  expect(await (await db()).getAllKeys("sessions")).toEqual([]);
  expect(await (await db()).getAllKeys("sets")).toEqual([]);
  expect((await cachedPrepared("plan-1", "w-a"))!.totals!.workouts).toBe(0);
  expect(syncer.status().unsaved).toBe(false); // the user deleted it
});

test("a workout with a failed save is not unsaved any more once the user deleted it", async () => {
  await rememberUser(fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await saveChange(null, state).catch(() => undefined);
  full.mockRestore();
  expect(syncer.status().unsaved).toBe(true);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
  });

  await deleteSession("s-1");

  expect(syncer.status().unsaved).toBe(false);
});

test("signing out asks first while a change could not be stored on this phone", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await saveChange(null, state).catch(() => undefined);
  full.mockRestore();
  stubFetch({ "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }) });

  const refused = await signOut().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(UnsyncedWork);
  expect(refused).toMatchObject({ sets: 0, workouts: 1 });

  await signOut({ discardUnsynced: true });
  expect(syncer.status().unsaved).toBe(false);
});

test("a save still waiting when the user signs out is dropped without a word", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  stubFetch({ "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }) });

  const go = await busyTurn();
  const saving = saveChange(null, state).catch(() => undefined);
  const leaving = signOut();
  await aMoment();
  go();
  await Promise.all([saving, leaving]);

  expect(await everythingStored()).toBe("[[],[],[],[true]]");
  expect(syncer.status().unsaved).toBe(false); // the next person has nothing unsaved
});

test("a deleted workout no longer counts in the kept prepared workouts", async () => {
  await rememberUser(fakeMe);
  await cachePrepared("plan-1", "w-a", benchWorkout(), await ask());
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  state = reduce(state, { type: "FINISH" }, T0 + 60_000);
  await saveChange(null, state);
  expect((await cachedPrepared("plan-1", "w-a"))!.totals!.workouts).toBe(1);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () => json(taken("s-1", "active", "set-1")),
    "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
  });

  await deleteSession("s-1");

  const kept = (await cachedPrepared("plan-1", "w-a"))!;
  expect(kept.totals!.workouts).toBe(0);
  expect(kept.stacks).toEqual([]);
});

test("a workout already deleted elsewhere counts as deleted", async () => {
  await rememberUser(fakeMe);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "DELETE /api/v1/sessions/s-9": () => json({ error: { code: "session_not_found" } }, 404),
  });

  await expect(deleteSession("s-9")).resolves.toBeUndefined();
});

test("deleting a plan drops it from the cache and asks for today again", async () => {
  stubFetch({ "DELETE /api/v1/plans/p-1": () => new Response(null, { status: 204 }) });
  client.setQueryData(["plans", "p-1"], { id: "p-1" });
  client.setQueryData(todayQuery.queryKey, { plan_id: "p-1", workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null });

  await deletePlan("p-1");

  expect(client.getQueryData(["plans", "p-1"])).toBeUndefined();
  expect(client.getQueryState(todayQuery.queryKey)?.isInvalidated).toBe(true);
});

test("settings saves go one at a time, so the last change is the one kept", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  const answers: ((r: Response) => void)[] = [];
  const fetchMock = vi.fn(
    (init: RequestInit) =>
      new Promise<Response>((resolve) => {
        const sent = JSON.parse(String(init.body));
        answers.push(() => resolve(json({ ...fakeMe.settings, units: sent.units })));
      }),
  );
  // Only the saves are counted: a change of unit also asks for Today's figures.
  vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "PUT" ? fetchMock(init) : Promise.resolve(json({}, 500)),
  );
  const settings: SettingsIn = { ...fakeMe.settings, locale: "en", units: "kg" };

  const first = saveSettings({ ...settings, units: "lb" });
  const second = saveSettings({ ...settings, units: "kg" });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  // The second waits for the first, so a slow first answer cannot land last.
  await new Promise((r) => setTimeout(r, 10));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  answers[0]!(new Response());
  await first;
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  answers[1]!(new Response());
  await second;

  expect(client.getQueryData<typeof fakeMe>(ME_KEY)?.settings.units).toBe("kg");
});

test.each([
  ["lb", true],
  ["kg", false],
] as const)("saving %s drops what Progress keeps only when the unit changes", async (units, dropped) => {
  client.setQueryData(ME_KEY, fakeMe);
  stubFetch({
    "PUT /api/v1/me/settings": () => json({ ...fakeMe.settings, units }),
    "GET /api/v1/progress/board": () => json({ error: { code: "internal" } }, 500),
  });
  // Today's figures are asked at once, so that the phone keeps them in the new unit.
  const prefetched = vi.spyOn(client, "prefetchQuery");
  const kept = [["progress", "plates", "12w", null], boardQuery(null).queryKey];
  for (const key of kept) client.setQueryData<unknown>(key, { in: "kg" });

  await saveSettings({ ...fakeMe.settings, locale: "en", units });

  for (const key of kept) expect(client.getQueryData(key)).toEqual(dropped ? undefined : { in: "kg" });
  expect(prefetched.mock.calls.map(([query]) => query.queryKey)).toEqual(dropped ? [boardQuery(null).queryKey] : []);
});

test.each([wallQuery, platesQuery])("a lift the server does not have is not asked for again", async (of) => {
  const query = of("12w", "gone");
  const fetchMock = stubFetch({
    [`GET /api/v1/progress/${String(query.queryKey[1])}`]: () => json({ error: { code: "exercise_not_found" } }, 404),
  });
  const trying = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } });

  await expect(trying.fetchQuery(query as never)).rejects.toBeInstanceOf(ApiErrorClass);

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("a failed settings save does not stop the next one", async () => {
  client.setQueryData(ME_KEY, fakeMe);
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return json({ ...fakeMe.settings, units: "lb" });
    }),
  );

  const settings: SettingsIn = { ...fakeMe.settings, locale: "en", units: "kg" };
  await expect(saveSettings(settings)).rejects.toBeInstanceOf(ApiErrorClass);
  await saveSettings({ ...settings, units: "lb" });
  expect(client.getQueryData<typeof fakeMe>(ME_KEY)?.settings.units).toBe("lb");
});
