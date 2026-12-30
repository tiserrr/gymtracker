// Two devices on one workout (ADR 0007): finished stays finished until a person reopens it, and
// phone and server agree on it. The phone is the app's real code; the server is the stand-in that
// is held to the real one's table of cases, and the tablet writes straight into it. W1 to W4 are
// the bugs this rule ended; the same requests run against the real server in
// backend/tests/test_session_status.py. Invented data.
import { QueryClient } from "@tanstack/react-query";

import { getQueryClient, ME_KEY, setQueryClient } from "../api/client";
import { deleteSession, type Today, todayQuery } from "../api/queries";
import {
  createWorkout,
  currentStep,
  reduce,
  type WorkoutEvent,
  type WorkoutState,
} from "../features/workout/workoutMachine";
import { planOps } from "../features/workout/planOps";
import { findResumable, loadWorkout, preparedWorkout, saveChange } from "../features/workout/workoutStore";
import { fakeMe, json } from "../test/render";
import { syncRows } from "../test/syncServer";
import { exerciseItem, prepared, preparedItem, repsSet, swapTo } from "../test/workoutFixtures";
import { cachedPrepared, clearOfflineData, db, rememberUser } from "./db";
import { listWorkouts, loadSession } from "./queue";
import { syncer, syncNow, type SyncIn } from "./sync";

const PLAN = "00000000-0000-4000-8000-0000000000b1";
const RDL = "romanian_deadlift";
const NOW = Date.parse("2026-12-16T18:00:00Z"); // a Wednesday
const S = "s-1";
const answer = prepared(
  [exerciseItem("i-rdl", RDL, [repsSet("p1", 90), repsSet("p2", 90), repsSet("p3", 90)])],
  [preparedItem("i-rdl", RDL, "Romanian deadlift", {})],
  { totals: { workouts: 40, sets: 700, volume_kg: "5000.000" } },
);

function startServer() {
  const server = {
    ...syncRows(),
    offline: false,
    /** What a new workout is prepared from: the plan as it is now. */
    plan: answer,
    /** The server stores the next sync, but its answer is lost on the way back. */
    loseAnswer: false,
    /** The next syncs refuse every session with this code. */
    refuse: null as "unknown_plan" | null,
    /** Runs once, when the server has stored a sync and its answer is on the way. */
    meanwhile: null as (() => Promise<unknown>) | null,
    /** Today's next answers are worked out, but arrive only after this. */
    todayWaits: null as Promise<void> | null,
    /** An app version from before `reopens`. */
    oldPhone: false,
    today(): Today {
      const rows = [...server.sessions.values()];
      const done = rows.filter((row) => row.status === "finished").map((row) => row.id);
      const day = { workout_id: "w-a", name: "Day A", predicted_s: 3600 };
      return {
        plan_id: PLAN,
        workouts: done.length > 0 ? [] : [{ ...day, reason: "weekday" }],
        week: [
          {
            ...day,
            weekday: 2,
            state: done.length > 0 ? "done" : "today",
            done_on: done.length > 0 ? "2026-12-16" : null,
          },
        ],
        next: { workout_id: "w-a", date: "2026-12-23" },
        done_this_week: done.length,
        done_sessions: done,
        rotated_from: null,
        active_session_id: rows.find((row) => row.status === "active")?.id ?? null,
        unseen_agent_changes: [],
      };
    },
  };
  const receive = (body: SyncIn) => {
    const sessions = body.sessions ?? [];
    if (server.oldPhone) for (const row of sessions) delete row.reopens;
    if (!server.refuse) return server.sync(body);
    const rejected = sessions.map(({ id }) => ({ id, code: server.refuse! }));
    const result = server.sync({ ...body, sessions: [] });
    return { ...result, rejected: [...rejected, ...result.rejected] };
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (server.offline) throw new TypeError("Failed to fetch");
    if (path.endsWith("/auth/me")) return json(fakeMe);
    if (path.endsWith("/today")) {
      const found = server.today();
      await server.todayWaits;
      return json(found);
    }
    if (path.endsWith("/prepare")) return json(server.plan);
    if (path.endsWith("/prepared")) return json(answer); // the plan it was started with
    if (path.endsWith("/sync")) {
      const result = receive(JSON.parse(String(init!.body)) as SyncIn);
      const { meanwhile } = server;
      server.meanwhile = null;
      await meanwhile?.();
      if (!server.loseAnswer) return json(result);
      server.loseAnswer = false;
      throw new TypeError("Failed to fetch");
    }
    const id = path.split("/").at(-1)!;
    if (init?.method === "DELETE") return new Response(null, { status: server.remove(id) ? 204 : 404 });
    const found = server.detail(id);
    return found ? json(found) : json({ error: { code: "session_not_found" } }, 404);
  });
  return server;
}

let server: ReturnType<typeof startServer>;

/** The app opened again: nothing in memory but who is signed in. */
function openApp() {
  setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  getQueryClient().setQueryData(ME_KEY, fakeMe);
}
/** From now on it is this many minutes after the start. */
const at = (minutes: number) => vi.setSystemTime(NOW + minutes * 60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = startServer();
  openApp();
});
afterEach(async () => {
  syncer.reset();
  vi.useRealTimers();
  await clearOfflineData();
});

/** What Today shows: the count, and the workout it offers to resume. */
async function today() {
  const shown = await getQueryClient().fetchQuery(todayQuery);
  const resume = await findResumable();
  return { done: shown.done_this_week, resume: shown.active_session_id ?? resume };
}
const DONE = { done: 1, resume: null };
const GOING = { done: 0, resume: S };

let sets = 0;
const SET = (): WorkoutEvent => ({ type: "SET_DONE", setId: `set-${++sets}` });
const SKIP: WorkoutEvent = { type: "REST_SKIP" };
const ADD = (setKey = "extra"): WorkoutEvent => ({ type: "ADD_SET", setKey });

/** These events on the open workout, `minutes` after the start, each saved. */
async function tap(state: WorkoutState, minutes: number, ...events: WorkoutEvent[]) {
  at(minutes);
  for (const event of events) {
    const after = reduce(state, event, Date.now());
    await saveChange(state, after);
    state = after;
  }
  return state;
}

/** Started on the phone, the first of three sets logged, all of it sent. */
async function started(): Promise<WorkoutState> {
  const created = createWorkout({ owner: fakeMe.id, sessionId: S, planId: PLAN, prepared: answer });
  const begun = reduce(created, { type: "START" }, NOW);
  await saveChange(null, begun);
  const state = await tap(begun, 1, SET(), SKIP);
  await syncNow();
  return state;
}

/** Started, all three sets logged and sent: finished. */
async function finished(): Promise<WorkoutState> {
  const state = await tap(await started(), 3, SET(), SKIP, SET());
  expect(state.status).toBe("finished");
  await syncNow();
  return state;
}

/** The tablet, which has the workout open too, finishes or changes it. */
function tablet(minutes: number, status: "active" | "finished") {
  const now = new Date(NOW + minutes * 60_000).toISOString();
  const row = server.sessions.get(S)!;
  const ended_at = status === "finished" ? now : null;
  const change = { ...row, status, ended_at, client_updated_at: now, reopens: false };
  server.sync({ sessions: [change], sets: [] });
}

test("W1: finished on the tablet while a change here waits: done, also without signal later", async () => {
  const state = await started();
  await today();
  server.offline = true;
  await tap(state, 2, ADD());
  tablet(5, "finished");

  server.offline = false;
  at(6);
  openApp();
  expect(await today()).toEqual(DONE);
  await syncNow();
  server.offline = true;
  at(10);
  openApp();
  expect(await today()).toEqual(DONE);

  // Opened all the same (a kept link): it is finished, and saving it changes nothing.
  const open = await loadWorkout(S).catch(() => null);
  if (open) await saveChange(null, open);
  server.offline = false;
  await syncNow();
  openApp();
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect(await today()).toEqual(DONE);
});

test("W1, only the sync has heard of it: Today without signal still says done", async () => {
  const state = await started();
  await today();
  await tap(state, 2, ADD());
  tablet(5, "finished");
  await syncNow();
  server.offline = true;
  openApp();
  expect(await today()).toEqual(DONE);
});

test.each([
  ["a set added", [ADD()]],
  ["a set removed", [{ type: "REMOVE_SET" }]],
  ["a set logged", [SET()]],
] as [string, WorkoutEvent[]][])(
  "W2: open here, finished on the tablet, then %s: it stays finished",
  async (_, events) => {
    const state = await started();
    tablet(5, "finished");
    const after = await tap(state, 6, ...events);
    await syncNow();

    expect(server.sessions.get(S)).toMatchObject({
      status: "finished",
      ended_at: new Date(NOW + 5 * 60_000).toISOString(),
    });
    // Nothing logged here is lost, and what this phone has reads as finished too.
    expect(server.detail(S)!.sets.map((set) => set.id).sort()).toEqual(Object.keys(after.sets).sort());
    expect(await loadSession(S)).toMatchObject({ status: "finished", endedAt: NOW + 5 * 60_000 });
    expect(await today()).toEqual(DONE);
  },
);

test.each([
  ["a set added", ADD()],
  ["a set removed", { type: "REMOVE_SET" }],
  ["a swap", swapTo("i-rdl", "good_morning")],
] as [string, WorkoutEvent][])(
  "W2 the other way round: resumed from the server here, then %s: it stays finished",
  async (_, event) => {
    await started();
    await clearOfflineData(); // this is the tablet now: its own, empty storage
    await rememberUser(fakeMe);
    openApp();
    const open = await loadWorkout(S);
    await saveChange(null, open); // as the screen does when it opens
    tablet(5, "finished"); // the phone, that is
    await tap(open, 6, event);
    await syncNow();
    expect(server.sessions.get(S)!.status).toBe("finished");
    expect(await today()).toEqual(DONE);
  },
);

describe("the plan was changed since the workout was started", () => {
  /** The same workout and items, another exercise and another number of sets, a new revision. */
  const changedPlan = () => {
    const changed = prepared(
      [
        exerciseItem("i-rdl", "good_morning", [repsSet("p1", 90)]),
        exerciseItem("i-new", "plank", [repsSet("n1", 60)]),
      ],
      [preparedItem("i-rdl", "good_morning", "Good morning"), preparedItem("i-new", "plank", "Plank")],
    );
    changed.session_template.plan_revision_id = "00000000-0000-4000-8000-0000000000bb";
    return changed;
  };

  /** This is the tablet now: its own storage, where only the next workout of the plan is kept. */
  async function onTheTablet() {
    server.plan = changedPlan();
    await clearOfflineData();
    await rememberUser(fakeMe);
    openApp();
    await preparedWorkout(PLAN, "w-a"); // as Today does
    return loadWorkout(S);
  }

  test("resumed on the tablet it is the workout it was started as, and stays so on the server", async () => {
    const phone = await started();
    const before = structuredClone(server.sessions.get(S)!);

    const open = await onTheTablet();
    expect(open.blocks).toEqual(phone.blocks);
    expect(open.cursor).toEqual(phone.cursor);
    expect(planOps(open).ops).toEqual([]); // nobody changed anything during it

    await saveChange(null, open);
    const done = await tap(open, 5, SET(), SKIP, SET());
    expect(done.status).toBe("finished");
    await syncNow();
    const after = server.sessions.get(S)!;
    expect(after.snapshot).toEqual(before.snapshot);
    expect(after.plan_revision_id).toBe(before.plan_revision_id);
    // The set of the phone and the two of the tablet: none lost, none twice.
    expect(server.detail(S)!.sets.map((set) => set.set_index).sort()).toEqual([0, 1, 2]);
  });

  test("a set added during it on the phone is still the only change it offers", async () => {
    await tap(await started(), 2, ADD());
    await syncNow();
    const open = await onTheTablet();
    expect(planOps(open).changes).toEqual([{ type: "add_set", itemId: "i-rdl" }]);
    expect(open.prepared.session_template.plan_revision_id).toBe(
      answer.session_template.plan_revision_id,
    );
  });

  test("the copy kept for the next workout is still the changed plan's", async () => {
    await started();
    await onTheTablet();
    const kept = await cachedPrepared(PLAN, "w-a");
    expect(kept!.session_template).toEqual(changedPlan().session_template);
  });

  test("a workout sent without its plan can be resumed too", async () => {
    await started();
    server.sessions.set(S, { ...server.sessions.get(S)!, plan_id: null });
    const open = await onTheTablet();
    expect(open).toMatchObject({ planId: null, status: "active" });
    expect(Object.keys(open.sets)).toHaveLength(1);
  });
});

test("W2, the first change after the update to this version: it stays finished", async () => {
  const state = await started();
  const store = await db();
  const { id, state: kept, synced, failed, renamed } = (await store.get("sessions", S))!;
  await store.put("sessions", { id, state: kept, synced, failed, renamed });
  tablet(5, "finished");
  await tap(state, 6, ADD());
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect(await today()).toEqual(DONE);
});

test("Resume hears of the finish, Today's answer is from before it: done, also without signal", async () => {
  const state = await started();
  await today();
  await tap(state, 2, ADD());
  tablet(5, "finished");
  expect(await findResumable()).toBeNull();
  server.offline = true;
  openApp();
  expect(await today()).toEqual(DONE);
});

test("only Today said it is done, without a time: opening it sends no guessed end", async () => {
  const state = await started();
  await today();
  tablet(5, "finished");
  await tap(state, 6, ADD());
  await getQueryClient().fetchQuery(todayQuery);
  const open = await loadWorkout(S);
  expect(open).toMatchObject({ status: "finished", endedAt: NOW + 60_000 }); // its last set here
  await saveChange(null, open);
  await syncNow();
  const ended = NOW + 5 * 60_000;
  expect(server.sessions.get(S)!.ended_at).toBe(new Date(ended).toISOString());
  expect((await loadSession(S))!.endedAt).toBe(ended);
});

test("finished here and reopened on the tablet: the first Today offers to resume it", async () => {
  await finished();
  const row = server.sessions.get(S)!;
  const client_updated_at = new Date(NOW + 9 * 60_000).toISOString();
  const again = { ...row, status: "active" as const, ended_at: null, client_updated_at };
  server.sync({ sessions: [{ ...again, reopens: true }], sets: [] });
  const shown = await getQueryClient().fetchQuery(todayQuery);
  expect(shown).toMatchObject({ done_this_week: 0, active_session_id: S });
});

test("W2: adding a set to the finished workout is how a person reopens it", async () => {
  const state = await started();
  tablet(5, "finished");
  await tap(state, 6, SET());
  await syncNow();
  const ended = (await loadSession(S))!;
  await tap(ended, 8, ADD());
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("active");
  expect(await today()).toEqual(GOING);
});

test("W3: finished without signal, changed on the tablet later: done, and never less", async () => {
  await today();
  const state = await started();
  await today();
  server.offline = true;
  await tap(state, 10, { type: "FINISH" });
  openApp();
  expect(await today()).toEqual(DONE);
  const seen: number[] = [];
  getQueryClient()
    .getQueryCache()
    .subscribe(() => {
      const shown = getQueryClient().getQueryData(todayQuery.queryKey);
      if (shown) seen.push(shown.done_this_week);
    });

  tablet(12, "active");
  server.offline = false;
  at(13);
  await syncNow();
  expect(await today()).toEqual(DONE);
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect(new Set(seen)).toEqual(new Set([1]));
  openApp();
  expect(await today()).toEqual(DONE);
});

test("W4: reopened with a set added; the tablet opens it with that set still to do", async () => {
  const done = await finished();
  await tap(done, 5, ADD());
  await syncNow();
  await clearOfflineData(); // the tablet: its own, empty storage
  await rememberUser(fakeMe);
  openApp();
  at(6);

  const open = await loadWorkout(S);
  expect(open.status).toBe("active");
  expect(currentStep(open)).toMatchObject({ number: 4, count: 4 });
  await saveChange(null, open); // as the screen does when it opens
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("active");

  await tap(open, 8, SET());
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect(server.detail(S)!.sets).toHaveLength(4);
});

test("S6: deleted on the tablet, a set logged here after it: it is back with that set (R3-5)", async () => {
  const state = await started();
  server.remove(S);
  await tap(state, 6, SET());
  await syncNow();
  expect(server.detail(S)).toMatchObject({ status: "active", sets: [{ id: `set-${sets}` }] });
  expect(Object.keys((await loadSession(S))!.sets)).toHaveLength(2); // none is lost here
});

test("deleted here, then made again and finished on the tablet that had it open: done", async () => {
  await started();
  await today();
  const row = server.sessions.get(S)!;
  await deleteSession(S);
  expect(server.sessions.size).toBe(0);
  expect(await today()).toEqual({ done: 0, resume: null });
  const later = new Date(NOW + 9 * 60_000).toISOString();
  const again = { ...row, status: "finished" as const, ended_at: later, client_updated_at: later };
  server.sync({ sessions: [again], sets: [] });
  openApp();
  expect(await today()).toEqual(DONE);
});

test("S7: the answer to a reopening is lost and the tablet finishes: done, once that is heard", async () => {
  const done = await finished();
  server.loseAnswer = true;
  await tap(done, 5, ADD());
  await syncNow();
  tablet(7, "finished");
  at(8);
  await syncer.retryNow();
  expect(server.sessions.get(S)!.status).toBe("finished");
  openApp();
  expect(await today()).toEqual(DONE);
});

test("S9: a reopening the server refuses for good: it stays done, and is counted once", async () => {
  const done = await finished();
  await today();
  server.refuse = "unknown_plan"; // its plan was deleted on the other device
  await tap(done, 5, ADD());
  await syncNow();
  expect((await listWorkouts()).map(({ is }) => is)).toEqual(["finished"]);
  server.offline = true;
  openApp();
  expect(await today()).toEqual(DONE);
  server.offline = false;
  openApp();
  expect(await today()).toEqual(DONE);
  // A later change does not carry the old reopening with it.
  server.refuse = null;
  await tap((await loadSession(S))!, 7, { type: "SET_NOTE", setId: "none", note: "" });
  expect(server.sessions.get(S)!.status).toBe("finished");
});

test("an older version of the app: a change there still reopens it, as before", async () => {
  const state = await started();
  tablet(5, "finished");
  server.oldPhone = true;
  await tap(state, 6, ADD());
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("active");
});

describe("one device", () => {
  test.each(["with", "without"])("finished and reopened %s signal", async (signal) => {
    const settle = async () => {
      if (signal === "with") await syncNow();
      openApp();
      return today();
    };
    const state = await started();
    await today();
    server.offline = signal === "without";
    const done = await tap(state, 5, { type: "FINISH" });
    expect(await settle()).toEqual(DONE);
    const reopened = await tap(done, 7, ADD());
    expect(await settle()).toEqual(GOING);
    await tap(reopened, 9, { type: "FINISH" });
    expect(await settle()).toEqual(DONE);

    server.offline = false;
    await syncNow();
    openApp();
    expect(await today()).toEqual(DONE);
    expect(server.sessions.get(S)).toMatchObject({
      status: "finished",
      ended_at: new Date(NOW + 9 * 60_000).toISOString(),
    });
  });

  test("the answer to a reopening was lost, then finished again: Today never drops it", async () => {
    const done = await finished();
    await today();
    server.loseAnswer = true;
    const reopened = await tap(done, 5, ADD());
    await syncNow();
    await tap(reopened, 7, SET());
    // Today is asked before the second finish is sent; its answer comes after it.
    let arrive!: () => void;
    server.todayWaits = new Promise((resolve) => (arrive = resolve));
    const worked = vi.spyOn(server, "today");
    const asked = getQueryClient().fetchQuery(todayQuery);
    await vi.waitFor(() => expect(worked).toHaveBeenCalled());
    await syncer.retryNow();
    expect(server.sessions.get(S)!.status).toBe("finished");
    arrive();
    expect(await asked).toMatchObject({ done_this_week: 1, active_session_id: null });
  });

  test("reopened without signal and changed again: still to resume, not done", async () => {
    const done = await finished();
    await today();
    server.offline = true;
    const reopened = await tap(done, 5, ADD());
    await tap(reopened, 6, SET(), SKIP, ADD("more"));
    server.offline = false;
    openApp();
    expect(await today()).toEqual(GOING);
    await syncNow();
    expect(server.sessions.get(S)!.status).toBe("active");
  });

  test("a reopening kept by a version that did not note it still reaches the server", async () => {
    const done = await finished();
    server.offline = true;
    await tap(done, 5, ADD());
    const store = await db();
    const { id, state, synced, failed, renamed } = (await store.get("sessions", S))!;
    await store.put("sessions", { id, state, synced, failed, renamed });
    // The app is updated, and one more change is made before there is signal.
    await tap((await loadSession(S))!, 7, ADD("more"));
    server.offline = false;
    await syncNow();
    expect(server.sessions.get(S)!.status).toBe("active");
    expect(await today()).toEqual(GOING);
  });

  test("changed again while its reopening is being sent: it stays open", async () => {
    const done = await finished();
    const reopened = await tap(done, 5, ADD());
    const sending = syncNow();
    await tap(reopened, 6, ADD("more"));
    await sending;
    await syncNow();
    expect(server.sessions.get(S)!.status).toBe("active");
    expect(await today()).toEqual(GOING);
  });
});

test("a reopening is told once: finished on the tablet since, a change here leaves it finished", async () => {
  const done = await finished();
  const reopened = await tap(done, 5, ADD());
  server.meanwhile = async () => {
    tablet(6, "finished");
    await tap(reopened, 7, ADD("more"));
  };
  await syncNow();
  await syncNow();
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect(await today()).toEqual(DONE);
});

test("a set logged while the answer is on its way is newer than it, and stays", async () => {
  const state = await started();
  tablet(5, "finished");
  const swapped = await tap(state, 6, ADD());
  const sending = syncNow();
  await tap(swapped, 7, SET());
  await sending;
  await syncNow();
  expect(server.detail(S)!.sets).toHaveLength(2);
  expect(server.sessions.get(S)!.status).toBe("finished");
  expect((await (await db()).getAll("sets")).every((record) => record.synced === 1)).toBe(true);
});

test("a workout the tablet finished is in the next prepared workout and counted once", async () => {
  await preparedWorkout(PLAN, "w-a");
  const state = await started();
  tablet(5, "finished");
  await tap(state, 6, ADD());
  await syncNow();
  server.offline = true;
  openApp();
  expect((await preparedWorkout(PLAN, "w-a")).totals!.workouts).toBe(41);
});
