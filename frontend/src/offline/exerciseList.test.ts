// The list of all exercises on this phone: kept for a gym without signal, each finished workout
// counted once in it, and nothing of it left behind for the next person or after consent is
// withdrawn. Through the app's own queries and storage. Invented data.
import { QueryClient } from "@tanstack/react-query";

import { ME_KEY, setQueryClient } from "../api/client";
import {
  activatePlan,
  createExercise,
  deletePlan,
  deleteSession,
  exerciseListQuery,
  planChanged,
  signOut,
  withdrawHealthConsent,
} from "../api/queries";
import type { components } from "../api/schema";
import { listWithFolds } from "../features/workout/rewards";
import { createWorkout, reduce, type WorkoutState } from "../features/workout/workoutMachine";
import { prefetchPrepared, saveChange } from "../features/workout/workoutStore";
import { fakeMe, json, onItsWay, stubFetch } from "../test/render";
import { serverHas } from "../test/syncServer";
import {
  exerciseItem,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
} from "../test/workoutFixtures";
import { ask } from "./asks";
import { getMeta, rememberUser } from "./db";
import { keepExerciseList, keptExerciseList } from "./exerciseList";
import { onDeleted, onSynced } from "./sync";
import { refreshShown } from "./today";

type ExerciseList = components["schemas"]["ExerciseList"];

const PLAN = "00000000-0000-4000-8000-0000000000b1";
const LIST = "GET /api/v1/workouts/exercises";
const NOW = Date.parse("2026-12-16T18:00:00Z");
const MIN = 60_000;

const last = (pain: number | null = null) => ({
  date: "2026-12-09",
  sets: [
    { set_index: 0, kg: "50.000", reps: 8, side: null, duration_s: null, distance_m: null, pain },
  ],
});
const marks = {
  start_kg: "40.000",
  left_kg: "50.000",
  right_kg: "50.000",
  reps: 8,
  seconds: null,
  meters: null,
  sessions: 3,
};
const bench = (over: Partial<typeof marks> = {}, held: "pain" | null = null) =>
  listedExercise("bench", "Bench press", {
    done: { last: last(held && 6), marks: { ...marks, ...over }, held },
  });
const curl = listedExercise("curl", "Curl");
const answer = (first = bench(), stacks: ExerciseList["stacks"] = []): ExerciseList => ({
  exercises: [first, curl],
  stacks,
});
const stack = (session_id: string) => ({
  session_id,
  date: "2026-12-16",
  workout_name: "Day A",
  blocks: [true],
});

const offline = () => {
  throw new TypeError("Failed to fetch");
};
const me = { ...fakeMe, health_consent: true };

let client: QueryClient;
/** The app opened again: nothing in memory but who is signed in. */
function reopen() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, me);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  reopen();
  await rememberUser(me);
});
afterEach(() => {
  vi.useRealTimers();
});

const askList = () => client.fetchQuery(exerciseListQuery);
const doneOf = async (slug: string) =>
  (await keptExerciseList())!.find((e) => e.slug === slug)!.done;

/** A one-set workout of `slug`, 60 kg × 6, finished on this phone and saved there. */
async function workOut(slug: string, sessionId = "s-1"): Promise<WorkoutState> {
  const workout = prepared(
    [exerciseItem("i", slug, [repsSet("p1", 90)])],
    [preparedItem("i", slug, slug)],
  );
  let state = createWorkout({ owner: me.id, sessionId, planId: PLAN, prepared: workout });
  state = reduce(state, { type: "START" }, NOW);
  await saveChange(null, state);
  const before = state;
  state = reduce(state, { type: "ADJUST", field: "kg", value: "60.000" }, NOW + MIN);
  state = reduce(state, { type: "ADJUST", field: "reps", value: 6 }, NOW + MIN);
  state = reduce(state, { type: "SET_DONE", setId: `${sessionId}-set` }, NOW + 2 * MIN);
  await saveChange(before, state);
  expect(state.status).toBe("finished");
  return state;
}

test("kept and read back without signal", async () => {
  expect(await keptExerciseList()).toBeNull();
  stubFetch({ [LIST]: () => json(answer()) });
  expect(await askList()).toEqual(answer().exercises);

  reopen();
  stubFetch({ [LIST]: offline });
  expect(await askList()).toEqual(answer().exercises);
  // What came from the phone is not taken for new: with signal it is asked for again.
  const fetched = stubFetch({ [LIST]: () => json(answer(bench({ sessions: 4 }))) });
  expect((await askList())[0]!.done!.marks.sessions).toBe(4);
  expect(fetched).toHaveBeenCalledTimes(1);
  // And what came from the server is not asked for at every look.
  await askList();
  expect(fetched).toHaveBeenCalledTimes(1);
});

test("without signal and without a kept list the query fails", async () => {
  stubFetch({ [LIST]: offline });
  await expect(askList()).rejects.toThrow();
});

test("a server error does not pass for no signal", async () => {
  stubFetch({ [LIST]: () => json(answer()) });
  await askList();
  reopen();
  stubFetch({ [LIST]: () => json({ error: { code: "forbidden" } }, 403) });
  await expect(askList()).rejects.toThrow();
});

test("a workout finished on this phone counts once: before it is sent, after, and once an answer lists it", async () => {
  stubFetch({ [LIST]: () => json(answer()) });
  await askList();

  const finished = await workOut("bench");
  const counted = { ...marks, left_kg: "60.000", right_kg: "60.000", sessions: 4 };
  expect((await doneOf("bench"))!.marks).toEqual(counted);
  // What is on screen follows at once.
  expect(client.getQueryData(exerciseListQuery.queryKey)![0]!.done!.marks).toEqual(counted);

  // Sent, while the answer from before is still the one kept.
  await serverHas(finished);
  expect((await doneOf("bench"))!.marks).toEqual(counted);

  // An answer that counts it.
  const fresh = answer(bench({ left_kg: "60.000", right_kg: "60.000", sessions: 4 }), [stack("s-1")]);
  stubFetch({ [LIST]: () => json(fresh) });
  await askList();
  expect((await doneOf("bench"))!.marks).toEqual(counted);
});

test("a workout the server had when it was asked is not added, also when the answer does not name it", async () => {
  stubFetch({ [LIST]: () => json(answer()) });
  await askList();
  const finished = await workOut("bench");
  await serverHas(finished);

  // The list alone still counts it here: the ask knows it was sent.
  expect((await ask()).sent).toContain("s-1");
  const fresh = answer(bench({ sessions: 9 }));
  await keepExerciseList(await ask(), fresh);
  expect((await doneOf("bench"))!.marks.sessions).toBe(9);
});

test("a workout finished before the first answer came counts in it", async () => {
  await workOut("bench");
  stubFetch({ [LIST]: () => json(answer()) });
  expect((await askList())[0]!.done!.marks.sessions).toBe(4);
});

test("an exercise first done offline has its bests in the list, and no last time", async () => {
  stubFetch({ [LIST]: () => json(answer()) });
  await askList();

  await workOut("curl");

  expect(await doneOf("curl")).toEqual({
    last: null,
    marks: { ...marks, start_kg: "60.000", left_kg: "60.000", right_kg: "60.000", reps: 6, sessions: 1 },
    held: null,
  });
  expect((await doneOf("bench"))!.marks).toEqual(marks);
});

test("no workouts to count: the list stays the one it was", () => {
  const { exercises } = answer();
  expect(listWithFolds(exercises, [])).toBe(exercises);
});

test("a workout deleted here is not counted any more", async () => {
  stubFetch({ [LIST]: () => json(answer()) });
  await askList();
  await workOut("bench");
  stubFetch({ "DELETE /api/v1/sessions/s-1": offline });
  await deleteSession("s-1");
  expect((await doneOf("bench"))!.marks).toEqual(marks);
});

test("signing out clears it", async () => {
  stubFetch({
    [LIST]: () => json(answer()),
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
  });
  await askList();
  await signOut({ discardUnsynced: true });

  expect(await getMeta("exercises")).toBeUndefined();
  expect(client.getQueryData(exerciseListQuery.queryKey)).toBeUndefined();
});

const consentRoutes = {
  "DELETE /api/v1/me/consent/health": () => new Response(null, { status: 204 }),
  "GET /api/v1/auth/me": () => json({ ...me, health_consent: false }),
};

test("withdrawing consent drops the kept list and asks again", async () => {
  stubFetch({ [LIST]: () => json(answer(bench({}, "pain"))), ...consentRoutes });
  await askList();
  expect((await doneOf("bench"))!.held).toBe("pain");

  await withdrawHealthConsent();
  expect(await getMeta("exercises")).toBeUndefined();
  expect(client.getQueryData(exerciseListQuery.queryKey)).toBeUndefined();

  const fetched = stubFetch({ [LIST]: () => json(answer()) });
  await askList();
  expect(fetched).toHaveBeenCalledTimes(1);
  expect((await doneOf("bench"))!.held).toBeNull();
});

describe("an answer that arrives late is not kept", () => {
  const painful = answer(bench({}, "pain"));

  async function lateAfter(happened: () => Promise<unknown>) {
    const late = onItsWay(painful);
    stubFetch({
      [LIST]: late.answer,
      "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
      ...consentRoutes,
    });
    const asking = askList().catch((error: unknown) => error);
    await late.asked;
    await happened();
    late.arrive();
    expect(await asking).toBeInstanceOf(Error);
    expect(await getMeta("exercises")).toBeUndefined();
    expect(client.getQueryData(exerciseListQuery.queryKey)).toBeUndefined();
  }

  test("after signing out", () => lateAfter(() => signOut({ discardUnsynced: true })));
  test("after consent was withdrawn", () => lateAfter(withdrawHealthConsent));
  test("after another person signed in", () =>
    lateAfter(() => rememberUser({ ...me, id: "00000000-0000-4000-8000-0000000000e2" })));
});

test("an older answer does not replace a newer one", async () => {
  const older = await ask();
  const newer = await ask();
  await keepExerciseList(newer, answer(bench({ sessions: 5 })));
  const shown = await keepExerciseList(older, answer());
  expect(shown[0]!.done!.marks.sessions).toBe(5);
  expect((await doneOf("bench"))!.marks.sessions).toBe(5);
});

describe("asked for again", () => {
  const plan = { id: PLAN, name: "Test plan", is_active: true };
  const stale = () => client.getQueryState(exerciseListQuery.queryKey)!.isInvalidated;
  const routes = {
    [LIST]: () => json(answer()),
    [`POST /api/v1/plans/${PLAN}/activate`]: () => json(plan),
    [`DELETE /api/v1/plans/${PLAN}`]: () => new Response(null, { status: 204 }),
    "POST /api/v1/exercises": () => json({ slug: "custom-1", name: "Mine" }, 201),
  };

  beforeEach(async () => {
    stubFetch(routes);
    await askList();
    expect(stale()).toBe(false);
  });

  // "held" goes by the plan followed.
  test("after changing a plan", async () => {
    await planChanged(PLAN);
    expect(stale()).toBe(true);
  });
  test("after activating a plan", async () => {
    await activatePlan(PLAN);
    expect(stale()).toBe(true);
  });
  test("after deleting a plan", async () => {
    await deletePlan(PLAN);
    expect(stale()).toBe(true);
  });
  test("after making an own exercise", async () => {
    await createExercise({} as Parameters<typeof createExercise>[0]);
    expect(stale()).toBe(true);
  });
  test("also when the figures on screen were drawn again meanwhile", async () => {
    await planChanged(PLAN);
    await refreshShown();
    expect(stale()).toBe(true);
  });
});

describe("Today keeps it ahead, beside the workouts", () => {
  const workout = prepared([], []);

  test("fetched after them", async () => {
    const asked: string[] = [];
    stubFetch({
      "POST /api/v1/workouts/prepare": () => (asked.push("workout"), json(workout)),
      [LIST]: () => (asked.push("list"), json(answer())),
    });
    await prefetchPrepared(PLAN, ["w-a"]);
    expect(asked).toEqual(["workout", "list"]);
    expect(await keptExerciseList()).toEqual(answer().exercises);
  });

  test("a failure there does not fail the workouts", async () => {
    stubFetch({
      "POST /api/v1/workouts/prepare": () => json(workout),
      [LIST]: () => json({ error: { code: "internal" } }, 500),
    });
    await expect(prefetchPrepared(PLAN, ["w-a"])).resolves.toBeUndefined();
    expect(await keptExerciseList()).toBeNull();
  });
});

test.each([
  ["a sync", () => onSynced()],
  ["a delete", () => Promise.resolve(onDeleted())],
  ["an exercise of the user's own", () => createExercise({} as never)],
])("an answer on its way when %s makes the list old does not count as new", async (_, happens) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  await rememberUser(fakeMe);
  const answer = (name: string) => ({ exercises: [listedExercise("bench", name)], stacks: [] });
  const late = onItsWay(answer("Before"));
  stubFetch({
    [LIST]: late.answer,
    "POST /api/v1/exercises": () => json({ slug: "mine", name: "Mine" }, 201),
  });
  const asking = client.prefetchQuery(exerciseListQuery);
  await late.asked;
  await happens();
  late.arrive();
  await asking;

  stubFetch({ [LIST]: () => json(answer("After")) });
  await client.prefetchQuery(exerciseListQuery);
  expect((await keptExerciseList())!.map((e) => e.name)).toEqual(["After"]);
});
