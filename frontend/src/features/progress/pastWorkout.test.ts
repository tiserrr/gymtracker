// Fixing a set of a workout that is not on this phone any more (spec §4.6): the set waits alone,
// is sent alone and then leaves the phone. The server here has the rules of the real one.
import { QueryClient } from "@tanstack/react-query";

import { getQueryClient, ME_KEY, setQueryClient } from "../../api/client";
import { deleteSession } from "../../api/queries";
import type { components } from "../../api/schema";
import { clearOfflineData, db, rememberUser } from "../../offline/db";
import { WorkoutDeleted } from "../../offline/marks";
import {
  counts,
  dropAllHealthData,
  forgetIfSent,
  inTurn,
  listWorkouts,
  loadSession,
  pending,
  saveAlone,
  setsAlone,
  startDelete,
  statesHere,
  unsynced,
  undoDelete,
} from "../../offline/queue";
import { syncer, type SyncIn, toSessionUpsert, toSetUpsert } from "../../offline/sync";
import { clearAllUnsaved } from "../../offline/unsaved";
import { fakeMe, json } from "../../test/render";
import { syncRows } from "../../test/syncServer";
import { benchWorkout, exerciseSummary } from "../../test/workoutFixtures";
import { createWorkout, liveSets, type LoggedSet, reduce, type WorkoutState } from "../workout/workoutMachine";
import { findResumable, loadWorkout, mergePending, onPhone, saveChange, toLogged } from "../workout/workoutStore";
import {
  editPastSet,
  pastHereQuery,
  pastServerQuery,
  pastWorkout,
  removePastSet,
  restorePastSet,
} from "./pastWorkout";

type SessionDetail = components["schemas"]["SessionDetail"];

const ID = "s-1";
const T0 = Date.UTC(2026, 11, 9, 17, 0, 0);
const PAST = { id: ID, owner: fakeMe.id };
const consenting = { ...fakeMe, health_consent: true };
const other = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" };

/** Three sets of bench press, 52.5 kg × 8, done and finished on 9 December. */
function finished(): WorkoutState {
  let state = createWorkout({ owner: fakeMe.id, sessionId: ID, planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  for (const n of [1, 2, 3]) {
    state = reduce(state, { type: "SET_DONE", setId: `set-${n}` }, T0 + n * 60_000);
    state = reduce(state, { type: "REST_SKIP" }, T0 + n * 60_000 + 1000);
  }
  return state;
}

type Answer = () => Response | Promise<Response>;

function serve() {
  const rows = syncRows();
  const server = {
    ...rows,
    offline: false,
    bodies: [] as SyncIn[],
    /** Answers the next syncs in place of the usual; `usual` does the usual. */
    onSync: [] as ((usual: Answer) => Response | Promise<Response>)[],
    refuseDelete: false,
    me: () => json(consenting),
    /** What GET /sessions/{id} waits for; it answers with what the server had when asked. */
    slow: null as Promise<void> | null,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (server.offline) throw new TypeError("Failed to fetch");
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/v1/auth/me") return server.me();
    if (pathname === "/api/v1/sync") {
      const body = JSON.parse(String(init!.body)) as SyncIn;
      server.bodies.push(body);
      const usual = () => json(server.sync(body));
      return (server.onSync.shift() ?? ((answer) => answer()))(usual);
    }
    if (pathname === "/api/v1/workouts/prepare") return json(benchWorkout());
    if (pathname.endsWith("/prepared")) return json(benchWorkout());
    if (pathname.endsWith("/summary")) {
      const there = server.sessions.has(pathname.split("/").at(-2)!);
      await server.slow;
      return there ? json({ duration_s: 3600, items: [] }) : json({}, 404);
    }
    const id = pathname.split("/").at(-1)!;
    if (init?.method === "DELETE") {
      if (server.refuseDelete) return json({ error: { code: "no", detail: null } }, 409);
      return server.remove(id) ? new Response(null, { status: 204 }) : json({}, 404);
    }
    const detail = server.detail(id);
    await server.slow;
    return detail ? json(detail) : json({ error: { code: "session_not_found", detail: null } }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return server;
}

/** The server has the workout, this phone has nothing of it. */
function onServer(server: ReturnType<typeof serve>, state = finished()) {
  server.sync({
    sessions: [toSessionUpsert(state)],
    sets: Object.values(state.sets).map((set) => toSetUpsert(set, ID)),
  });
  return state;
}

/** The workout as its sheet reads it when it opens. */
async function open() {
  const client = getQueryClient();
  const here = await client.fetchQuery({ ...pastHereQuery(ID), staleTime: 0 });
  const answer = here.state
    ? undefined
    : await client.fetchQuery({ ...pastServerQuery(ID), retry: false });
  return pastWorkout(here, answer)!;
}
const figuresOf = ({ exercises }: Awaited<ReturnType<typeof open>>) =>
  exercises.flatMap(({ sets }) => sets.map(({ set }) => [set.id, set.kg, set.reps]));

/** Finished here and all sent, but not let go of: Done was tapped without signal, say. */
async function sentButHere() {
  await saveChange(null, state);
  await syncer.syncNow();
  expect(await counts()).toEqual({ pending: 0, failed: 0 });
  expect(await loadSession(ID)).not.toBeNull();
}

/** Another device changes the second set. */
const elsewhere = (over: Partial<LoggedSet>) =>
  server.sync({
    sessions: [],
    sets: [toSetUpsert({ ...state.sets["set-2"]!, updatedAt: Date.now() + 1000, ...over }, ID)],
  });

const kg = (n: number) => ({ kg: `${n}.000` });
const setOf = (state: WorkoutState, id: string) => ({ ...state.sets[id]!, stepKey: null });
const stored = async () => (await db()).getAll("sets");

let server: ReturnType<typeof serve>;
let state: WorkoutState;

beforeEach(async () => {
  const client = new QueryClient();
  setQueryClient(client);
  client.setQueryData(ME_KEY, consenting);
  await rememberUser(consenting as Parameters<typeof rememberUser>[0]);
  server = serve();
  state = onServer(server);
});

describe("a set fixed without its workout", () => {
  test("waits alone, is sent alone and then leaves the phone", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await syncer.syncNow();
    expect((await setsAlone(ID)).map((s) => [s.id, s.kg])).toEqual([["set-2", "55.000"]]);
    expect(await counts()).toEqual({ pending: 1, failed: 0 });

    server.offline = false;
    await syncer.retryNow();
    expect(server.bodies.at(-1)!.sessions).toEqual([]);
    expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
    expect(server.sessions.get(ID)!.status).toBe("finished");
    expect(await stored()).toEqual([]);
  });

  test("shows as no workout anywhere on the phone", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    expect(await listWorkouts()).toEqual([]);
    expect((await statesHere()).size).toBe(0);
    expect(await loadSession(ID)).toBeNull();
    expect(await findResumable()).toBeNull();
    await forgetIfSent(ID); // Today tidying up does not lose it
    expect(await setsAlone(ID)).toHaveLength(1);
  });

  test("changed again while it is sent: the second edit stays and goes too", async () => {
    server.onSync.push(async (usual) => {
      const answer = await usual();
      await editPastSet(PAST, setOf(state, "set-2"), kg(60));
      return answer;
    });
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await syncer.syncNow();
    expect(server.bodies.map((b) => b.sets![0]!.weight_kg)).toEqual(["55.000", "60.000"]);
    expect(server.sets.get("set-2")!.weight_kg).toBe("60.000");
    expect(await stored()).toEqual([]);
  });

  test("is a deleted one when removed, and Undo after it was sent brings it back", async () => {
    // The server's stamp is ahead of this phone's clock, as another device's may be.
    const ahead = { ...setOf(state, "set-2"), updatedAt: Date.now() + 3_600_000 };
    server.sync({ sessions: [], sets: [toSetUpsert(ahead, ID)] });
    const removed = await removePastSet(PAST, ahead);
    await syncer.syncNow();
    expect(server.sets.get("set-2")!.deleted).toBe(true);
    expect(await stored()).toEqual([]);

    await restorePastSet(PAST, removed);
    await syncer.syncNow();
    expect(server.sets.get("set-2")!.deleted).toBe(false);
  });

  test("a second fix starts from the first one, also from an older picture of the set", async () => {
    server.offline = true;
    const old = setOf(state, "set-2");
    await editPastSet(PAST, old, kg(55));
    await removePastSet(PAST, old);
    expect((await setsAlone(ID)).map((s) => [s.kg, s.removed])).toEqual([["55.000", true]]);
  });
});

describe("the newer edit wins", () => {
  const desktop = (at: number) =>
    server.sync({
      sessions: [],
      sets: [toSetUpsert({ ...state.sets["set-2"]!, kg: "70.000", updatedAt: at }, ID)],
    });
  const detail = () => server.detail(ID) as unknown as SessionDetail;
  const shown = async () =>
    mergePending(detail(), await setsAlone(ID)).find((s) => s.id === "set-2")!.kg;

  test("the phone's, made after the desktop's", async () => {
    server.offline = true;
    desktop(Date.now() - 60_000);
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    expect(await shown()).toBe("55.000");
    server.offline = false;
    await syncer.retryNow();
    expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
  });

  test("the desktop's, made after the phone's", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    desktop(Date.now() + 60_000);
    expect(await shown()).toBe("70.000");
    server.offline = false;
    await syncer.retryNow();
    expect(server.sets.get("set-2")!.weight_kg).toBe("70.000");
    expect(await stored()).toEqual([]);
  });

  test("a set put back here that the server has as removed is shown", async () => {
    server.offline = true;
    const removed = await removePastSet(PAST, setOf(state, "set-2"));
    const back = await restorePastSet(PAST, removed);
    const without = { ...detail(), sets: detail().sets.filter((s) => s.id !== "set-2") };
    expect(mergePending(without, [back]).map((s) => s.id).sort()).toEqual(["set-1", "set-2", "set-3"]);
    expect(toLogged(detail().sets[0]!)).toMatchObject({ id: "set-1", kg: "52.500", removed: false });
  });
});

describe("what the server refuses", () => {
  test("a workout deleted elsewhere: the fix goes, and no workout is sent again", async () => {
    server.remove(ID);
    const outdated = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await syncer.syncNow();
    expect(await stored()).toEqual([]);
    expect(await counts()).toEqual({ pending: 0, failed: 0 });
    expect(server.bodies.every((b) => b.sessions!.length === 0)).toBe(true);
    // The open sheet asks again and learns it.
    expect(outdated).toHaveBeenCalledWith({ queryKey: ["progress"] });
    outdated.mockRestore();
  });

  test("an id that is taken is not given a new one: that would be a second set", async () => {
    server.onSync.push(() =>
      json({ accepted_ids: [], rejected: [{ id: "set-2", code: "id_conflict" }], sessions: [] }),
    );
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await syncer.syncNow();
    expect((await stored()).map((r) => [r.id, r.failed])).toEqual([["set-2", "id_conflict"]]);
    expect(await counts()).toEqual({ pending: 0, failed: 1 });
  });
});

describe("whose it is", () => {
  test("refused when someone else is signed in by now", async () => {
    await rememberUser(other as Parameters<typeof rememberUser>[0]);
    await expect(editPastSet(PAST, setOf(state, "set-2"), kg(55))).rejects.toThrow("cleared_meanwhile");
    expect(await stored()).toEqual([]);
  });

  test("asked about before signing out, then gone; the next person never sees it", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    expect(await unsynced()).toEqual({ sets: 1, workouts: 0, deletes: 0 });
    // Without its owner's name on this phone nothing of it counts.
    await (await db()).put("meta", other, "me");
    expect((await pending()).sets).toEqual([]);
    expect(await setsAlone(ID)).toEqual([]);
    await rememberUser(fakeMe as Parameters<typeof rememberUser>[0]);
    expect(await stored()).toEqual([]);
  });

  test("goes with its owner also when a workout of nobody known has the same id", async () => {
    server.offline = true;
    const nobodys = { ...state, owner: undefined };
    await (await db()).put("sessions", { id: ID, state: nobodys, synced: 1, failed: null, renamed: false });
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await rememberUser(other as Parameters<typeof rememberUser>[0]);
    expect(await stored()).toEqual([]);
  });

  test("signing out empties it", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await clearOfflineData();
    expect(await stored()).toEqual([]);
  });

  test("withdrawn health consent takes its pain, also from a sheet still open", async () => {
    server.offline = true;
    const sore = { ...setOf(state, "set-2"), pain: 4 };
    await editPastSet(PAST, sore, kg(55));
    expect((await setsAlone(ID))[0]!.pain).toBe(4);
    await dropAllHealthData();
    expect((await setsAlone(ID))[0]!.pain).toBeNull();
    await editPastSet(PAST, { ...setOf(state, "set-1"), pain: 6 }, kg(55));
    expect((await setsAlone(ID)).map((s) => s.pain)).toEqual([null, null]);
  });
});

describe("deleting the workout", () => {
  test("takes the waiting fix along and accepts no other", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await startDelete(ID);
    expect(await stored()).toEqual([]);
    await expect(editPastSet(PAST, setOf(state, "set-1"), kg(55))).rejects.toThrow(WorkoutDeleted);
    await undoDelete(ID);
    expect((await setsAlone(ID)).map((s) => s.kg)).toEqual(["55.000"]);
  });

  test("refused by the server: the fix is back, and is sent", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await syncer.syncNow();
    server.offline = false;
    server.refuseDelete = true;
    await expect(deleteSession(ID)).rejects.toThrow("delete_refused");
    await syncer.retryNow();
    expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
  });
});

describe("a workout that is on the phone", () => {
  test("is changed there, whole, and the set is not kept twice", async () => {
    server.offline = true;
    await saveChange(null, state);
    await editPastSet(PAST, state.sets["set-2"]!, kg(55));
    const removed = await removePastSet(PAST, state.sets["set-3"]!);
    expect((await loadSession(ID))!.sets["set-2"]!.kg).toBe("55.000");
    expect(liveSets((await loadSession(ID))!)).toHaveLength(2);
    await restorePastSet(PAST, removed);
    const here = (await loadSession(ID))!;
    expect(liveSets(here)).toHaveLength(3);
    expect(here.status).toBe("finished");
    expect(await stored()).toHaveLength(3);
    expect((await stored()).every((r) => r.owner === undefined)).toBe(true);
  });

  test("come here between the look and the write: the write leaves the set to the workout", async () => {
    server.offline = true;
    await saveChange(null, state);
    expect(await saveAlone(PAST, setOf(state, "set-2"), kg(55))).toBeNull();
    expect((await loadSession(ID))!.sets).toEqual(state.sets);
  });

  test("brought here by another tab just before the write: it is changed there", async () => {
    server.offline = true;
    let arrive = () => {};
    const other = inTurn(async () => {
      await new Promise<void>((resolve) => (arrive = resolve));
      const record = { synced: 1, failed: null, renamed: false } as const;
      for (const set of Object.values(state.sets)) {
        await (await db()).put("sets", { id: set.id, sessionId: ID, set, ...record });
      }
      await (await db()).put("sessions", { id: ID, state, ...record });
    });
    const fix = editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await new Promise((resolve) => setTimeout(resolve, 20)); // it has looked, and waits its turn
    arrive();
    await Promise.all([other, fix]);
    expect((await loadSession(ID))!.sets["set-2"]!.kg).toBe("55.000");
    expect((await stored()).every((r) => r.owner === undefined)).toBe(true);
  });

  test("what does not change it is not saved", async () => {
    server.offline = true;
    await saveChange(null, state);
    const removed = await removePastSet(PAST, state.sets["set-3"]!);
    expect(await removePastSet(PAST, removed)).toEqual(removed);
  });

  test("two fixes at once both hold", async () => {
    server.offline = true;
    await saveChange(null, state);
    await Promise.all([
      editPastSet(PAST, state.sets["set-1"]!, kg(55)),
      editPastSet(PAST, state.sets["set-2"]!, kg(60)),
    ]);
    const { sets } = (await loadSession(ID))!;
    expect([sets["set-1"]!.kg, sets["set-2"]!.kg]).toEqual(["55.000", "60.000"]);
  });

  test("let go of since the sheet opened: the set goes alone", async () => {
    await saveChange(null, state);
    await syncer.syncNow();
    await forgetIfSent(ID);
    await editPastSet(PAST, state.sets["set-2"]!, kg(55));
    await syncer.syncNow();
    expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
    expect(await loadSession(ID)).toBeNull();
  });

  test("opened again while a fix waits: it has the fix, on its step, still to be sent", async () => {
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await removePastSet(PAST, setOf(state, "set-3"));
    await syncer.syncNow();
    server.offline = false;
    const opened = await loadWorkout(ID);
    const fixed = opened.sets["set-2"]!;
    expect([fixed.kg, fixed.stepKey]).toEqual(["55.000", state.sets["set-2"]!.stepKey]);
    expect(liveSets(opened).map((s) => s.id)).toEqual(["set-1", "set-2"]);
    await saveChange(null, opened); // as the workout screen does
    expect((await loadSession(ID))!.sets).toEqual(opened.sets);
    expect((await pending()).sets.map((r) => r.id).sort()).toEqual(["set-2", "set-3"]);
    await syncer.retryNow();
    expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
  });

  test("brought back by another tab, it does not write its older set over the fix", async () => {
    await saveChange(null, state);
    await syncer.syncNow();
    await forgetIfSent(ID);
    server.offline = true;
    await editPastSet(PAST, setOf(state, "set-2"), kg(55));
    await saveChange(state, reduce(state, { type: "SET_EDIT", setId: "set-1", values: kg(60) }, Date.now()));
    const { sets } = (await loadSession(ID))!;
    expect([sets["set-1"]!.kg, sets["set-2"]!.kg]).toEqual(["60.000", "55.000"]);
    expect(sets["set-2"]!.stepKey).toBe(state.sets["set-2"]!.stepKey);
  });
});

describe("a finished workout all sent but still on the phone", () => {
  beforeEach(sentButHere);

  test("shows what another device changed since", async () => {
    elsewhere({ kg: "70.000" });
    expect(figuresOf(await open())[1]).toEqual(["set-2", "70.000", 8]);
    expect(await loadSession(ID)).toBeNull();
  });

  test("a fix here leaves the other device's in place", async () => {
    elsewhere({ kg: "70.000" });
    const shown = (await open()).exercises[0]!.sets[1]!.set;
    await editPastSet(PAST, shown, { reps: 7 });
    await syncer.syncNow();
    expect(server.sets.get("set-2")).toMatchObject({ weight_kg: "70.000", reps: 7 });
  });

  test("deleted elsewhere: opening learns it, and a fix does not bring it back", async () => {
    server.remove(ID);
    await expect(open()).rejects.toMatchObject({ status: 404 });
    await editPastSet(PAST, state.sets["set-1"]!, kg(60));
    await syncer.syncNow();
    expect(server.sessions.size).toBe(0);
    expect(await stored()).toEqual([]);
  });

  test("without signal the copy is shown, stays and can be fixed", async () => {
    server.offline = true;
    expect(figuresOf(await open())[1]).toEqual(["set-2", "52.500", 8]);
    await editPastSet(PAST, state.sets["set-2"]!, kg(55));
    expect((await loadSession(ID))!.sets["set-2"]!.kg).toBe("55.000");
  });

  test("one with something unsent, or reopened, is not asked about", async () => {
    server.offline = true;
    await editPastSet(PAST, state.sets["set-2"]!, kg(55));
    server.offline = false;
    elsewhere({ kg: "70.000", updatedAt: T0 });
    expect(figuresOf(await open())[1]).toEqual(["set-2", "55.000", 8]);
    expect(await loadSession(ID)).not.toBeNull();
  });

  describe("on a weak signal", () => {
    let answer: () => void;
    beforeEach(() => {
      server.slow = new Promise((resolve) => (answer = resolve));
    });
    const arrived = () => vi.waitFor(async () => expect(await loadSession(ID)).toBeNull());

    test("the copy is shown after a short wait; the late answer takes its place", async () => {
      elsewhere({ kg: "70.000" });
      const asked = Date.now();
      expect(figuresOf(await open())[1]).toEqual(["set-2", "52.500", 8]);
      expect(Date.now() - asked).toBeLessThan(3000);
      answer();
      await arrived();
      // There at once: the open sheet has no moment without the workout.
      const held = getQueryClient().getQueryData(pastServerQuery(ID).queryKey);
      const here = await getQueryClient().fetchQuery({ ...pastHereQuery(ID), staleTime: 0 });
      expect(figuresOf(pastWorkout(here, held)!)[1]).toEqual(["set-2", "70.000", 8]);
    });

    test.each([false, true])("a fix made meanwhile is kept and sent (sent before: %s)", async (sent) => {
      await open();
      if (!sent) server.offline = true;
      await editPastSet(PAST, state.sets["set-2"]!, kg(55));
      await syncer.syncNow();
      answer();
      await arrived();
      const held = getQueryClient().getQueryData(pastServerQuery(ID).queryKey);
      const here = await getQueryClient().fetchQuery({ ...pastHereQuery(ID), staleTime: 0 });
      expect(here.unsent).toBe(!sent);
      expect(figuresOf(pastWorkout(here, held)!)[1]).toEqual(["set-2", "55.000", 8]);
      server.offline = false;
      await syncer.retryNow();
      expect(server.sets.get("set-2")!.weight_kg).toBe("55.000");
      expect(await stored()).toEqual([]);
    });

    test("deleted elsewhere: a fix made meanwhile does not bring it back", async () => {
      server.remove(ID);
      await open();
      await editPastSet(PAST, state.sets["set-2"]!, kg(55));
      answer();
      await arrived();
      await syncer.syncNow();
      expect(server.sessions.size).toBe(0);
      expect(await stored()).toEqual([]);
    });
  });

  test("a fix this phone could not store holds the copy here", async () => {
    let answer = () => {};
    server.slow = new Promise((resolve) => (answer = resolve));
    await open();
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(editPastSet(PAST, state.sets["set-2"]!, kg(55))).rejects.toThrow("full");
    put.mockRestore();
    answer();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await loadSession(ID)).not.toBeNull();
    expect((await onPhone(ID))!.sets["set-2"]!.kg).toBe("55.000");
    clearAllUnsaved();
  });
});

describe("pain the server has while this phone remembers no consent", () => {
  beforeEach(async () => {
    elsewhere({ pain: 6 });
    await rememberUser(fakeMe as Parameters<typeof rememberUser>[0]);
  });

  test("consent given on another device: a fix keeps it", async () => {
    const shown = (await open()).exercises[0]!.sets[1]!.set;
    await editPastSet(PAST, shown, kg(55));
    await syncer.syncNow();
    expect(server.sets.get("set-2")).toMatchObject({ weight_kg: "55.000", pain: 6 });
  });

  test("withdrawn meanwhile: it is not kept here", async () => {
    server.me = () => json(fakeMe);
    server.offline = false;
    const shown = (await open()).exercises[0]!.sets[1]!.set;
    server.offline = true;
    await editPastSet(PAST, shown, kg(55));
    expect((await setsAlone(ID))[0]!.pain).toBeNull();
  });

  test("who cannot be asked, cannot fix it", async () => {
    server.me = () => json({}, 500);
    await expect(open()).rejects.toMatchObject({ status: 500 });
  });
});

test("Undo of a set the workout on the phone has not heard of puts it in", async () => {
  const removed = await removePastSet(PAST, setOf(state, "set-2"));
  await syncer.syncNow();
  const opened = await loadWorkout(ID); // the server leaves removed sets out
  expect(opened.sets["set-2"]).toBeUndefined();
  const back = await restorePastSet(PAST, removed);
  expect(back).toMatchObject({ removed: false, stepKey: state.sets["set-2"]!.stepKey });
  await syncer.syncNow();
  expect(server.sets.get("set-2")!.deleted).toBe(false);
});

test("Undo is refused, not passed over, when the set was done again meanwhile", async () => {
  await saveChange(null, state);
  const removed = await removePastSet(PAST, state.sets["set-2"]!);
  const now = (await loadSession(ID))!;
  const again = { ...state.sets["set-2"]!, id: "set-9" };
  await saveChange(now, { ...now, sets: { ...now.sets, "set-9": again } });
  await expect(restorePastSet(PAST, removed)).rejects.toThrow("not_restored");
});

test("a set without a section is sent without one", async () => {
  server.sets.set("set-2", { ...server.sets.get("set-2")!, section_id: null });
  const shown = (await open()).exercises[0]!.sets[1]!.set;
  await editPastSet(PAST, shown, kg(55));
  await syncer.syncNow();
  expect(server.sets.get("set-2")).toMatchObject({ weight_kg: "55.000", section_id: null });
});

test("a full phone says so, and nothing is half stored", async () => {
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await expect(editPastSet(PAST, setOf(state, "set-2"), kg(55))).rejects.toThrow("full");
  put.mockRestore();
  expect(await stored()).toEqual([]);
});


test("on the phone each lift has its name and last time, also a swapped-in one", () => {
  const prepared = benchWorkout();
  const [item] = prepared.items;
  prepared.items.push({ ...item!, item_id: "i-gone", exercise: null, substitutes: [], last: null });
  const swap = exerciseSummary("dumbbell-press", "Dumbbell press");
  item!.substitutes = [{ ...swap, reason: null, held: null }];
  const swapped = { ...state.sets["set-3"]!, slug: swap.slug };
  const shown = pastWorkout(
    {
      state: { ...state, prepared, sets: { ...state.sets, "set-3": swapped } },
      waiting: [],
      unsent: true,
    },
    undefined,
  )!;
  expect(shown.exercises.map(({ lift, sets }) => [lift?.name, sets.map((s) => s.last?.kg)])).toEqual([
    [item!.exercise!.name, ["50.000", "50.000"]],
    [swap.name, [undefined]], // last time was another lift
  ]);
  expect(shown).toMatchObject({ amount: { sets: 3 }, unsent: true });
});
