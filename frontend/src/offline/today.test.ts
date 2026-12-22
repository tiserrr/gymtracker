// Today and its figures without signal, through the app's own queries and storage: kept answers,
// workouts finished offline, the sync, and the day after. "The same to go as Lift" is always
// checked against `liftPlate`, the function Lift draws its plate from. Invented data.
import { QueryClient } from "@tanstack/react-query";

import { ME_KEY, setQueryClient } from "../api/client";
import {
  boardQuery,
  type Board,
  deleteSession,
  meQuery,
  type Today,
  todayQuery,
} from "../api/queries";
import type { Marks } from "../lib/bests";
import { foldOf, liftPlate, withFolds } from "../features/workout/rewards";
import { createWorkout, currentStep, reduce, type WorkoutState } from "../features/workout/workoutMachine";
import {
  findResumable,
  prefetchPrepared,
  preparedWorkout,
  saveChange,
} from "../features/workout/workoutStore";
import { fakeMe, json, stubFetch } from "../test/render";
import { exerciseItem, prepared, preparedItem, repsSet } from "../test/workoutFixtures";
import { db, getMeta, setMeta } from "./db";
import keptToday from "./kept/today.json";
import { settleSession, settleSet } from "./queue";
import { onSynced } from "./sync";

const PLAN = "00000000-0000-4000-8000-0000000000b1";
const RDL = "romanian_deadlift";
const MIN = 60_000;
const NOW = Date.parse("2026-12-16T18:00:00Z"); // a Wednesday
const DAY = 24 * 60 * MIN;
const chosen = { planId: PLAN, workoutId: "w-a" };

const marks: Marks = {
  start_kg: "62.500",
  left_kg: "75.000",
  right_kg: "75.000",
  reps: 8,
  seconds: null,
  meters: null,
  sessions: 3,
};
const answer = prepared(
  [exerciseItem("i-rdl", RDL, [repsSet("p1", 90)])],
  [preparedItem("i-rdl", RDL, "Romanian deadlift", { marks })],
  { totals: { workouts: 40, sets: 700, volume_kg: "5000.000" } },
);
const board: Board = {
  goal: {
    slug: RDL,
    name: "Romanian deadlift",
    family: "weight",
    next: "80",
    now: "75.000",
    to_go: "5.000",
    fraction: 0.5,
  },
  nearly: [],
  stacks: [],
  plates: [],
  plates_total: 5,
};
const today: Today = {
  plan_id: PLAN,
  workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3600, reason: "weekday" }],
  week: [
    { workout_id: "w-a", name: "Day A", weekday: 2, predicted_s: 3600, state: "today", done_on: null },
  ],
  next: { workout_id: "w-a", date: "2026-12-23" },
  done_this_week: 0,
  active_session_id: null,
};

const offline = () => {
  throw new TypeError("Failed to fetch");
};
const server = (parts: { today?: Today; board?: Board; prepared?: unknown } = {}) =>
  stubFetch({
    "GET /api/v1/today": () => json(parts.today ?? today),
    "GET /api/v1/progress/board": () => json(parts.board ?? board),
    "POST /api/v1/workouts/prepare": () => json(parts.prepared ?? answer),
  });
const noSignal = () =>
  stubFetch({
    "GET /api/v1/today": offline,
    "GET /api/v1/progress/board": offline,
    "POST /api/v1/workouts/prepare": offline,
  });

let client: QueryClient;
/** The app opened again: nothing in memory but who is signed in. */
function reopen(settings: Partial<typeof fakeMe.settings> = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, { ...fakeMe, settings: { ...fakeMe.settings, ...settings } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  reopen();
});
afterEach(() => {
  vi.useRealTimers();
});

const askToday = () => client.fetchQuery(todayQuery);
const askBoard = (of: typeof chosen | null = chosen) => client.fetchQuery(boardQuery(of));

/** Today opened with signal: the three requests, kept on the phone. */
async function openToday() {
  server();
  await askToday();
  await askBoard();
  await prefetchPrepared(PLAN, ["w-a"]);
}

/** The one-set workout, started from the prepared copy and finished with this weight × 6. */
async function workOut(kg: string, sessionId = "s-1", at = Date.now()): Promise<WorkoutState> {
  const workout = await preparedWorkout(PLAN, "w-a");
  let state = createWorkout({ sessionId, planId: PLAN, prepared: workout });
  state = reduce(state, { type: "START" }, at);
  await saveChange(null, state);
  const before = state;
  state = reduce(state, { type: "ADJUST", field: "kg", value: kg }, at + MIN);
  state = reduce(state, { type: "ADJUST", field: "reps", value: 6 }, at + MIN);
  state = reduce(state, { type: "SET_DONE", setId: `${sessionId}-set` }, at + 2 * MIN);
  await saveChange(before, state);
  expect(state.status).toBe("finished");
  return state;
}

/** The goal on Lift, if the workout were started now. */
async function liftGoal() {
  const workout = await preparedWorkout(PLAN, "w-a");
  let state = createWorkout({ sessionId: "s-look", planId: PLAN, prepared: workout });
  state = reduce(state, { type: "START" }, Date.now());
  const plate = liftPlate(state, currentStep(state)!, "kg");
  if (plate.kind !== "next") throw new Error(`Lift shows ${plate.kind}`);
  return plate.goal;
}

/** Today and Lift say the same, with the one workout counted once: 5 plates before, now 6. */
async function expectSameAsLift(shown: Board | undefined) {
  const lift = await liftGoal();
  expect(shown!.goal.slug).toBe(RDL);
  expect(Number(shown!.goal.to_go)).toBe(lift.toGo);
  expect(Number(shown!.goal.next)).toBe(lift.next);
  expect(lift.next).toBe(90);
  expect(shown!.plates.map((p) => [Number(p.value), p.won_on])).toEqual([[80, "2026-12-16"]]);
  expect(shown!.plates_total).toBe(6);
  expect(shown!.stacks.map((s) => s.session_id)).toEqual(["s-1"]);
}

/** The server accepted the workout: every record of it on this phone is sent. */
async function accepted(state: WorkoutState) {
  await settleSession(state.sessionId, state.sessionUpdatedAt, null);
  for (const set of Object.values(state.sets)) {
    const sent = { stamp: set.updatedAt, sessionId: state.sessionId };
    await settleSet(set.id, sent, { failed: null, dropPain: false });
  }
}

/** The figures as numbers: "75.000" from the server and "75" from the phone are the same. */
const figures = (shown: Board | undefined) => {
  const { goal, plates, ...rest } = shown!;
  const [next, now, toGo] = [goal.next, goal.now, goal.to_go].map(Number);
  const values = plates.map((plate) => ({ ...plate, value: Number(plate.value) }));
  return { ...rest, plates: values, goal: { ...goal, next, now, to_go: toGo } };
};

const inMemory = () => client.getQueryData(boardQuery(chosen).queryKey);

test("before anything is finished Today says what Lift says, with and without signal", async () => {
  await openToday();
  const online = await askBoard();
  expect(online).toEqual(board);
  expect(Number(online.goal.to_go)).toBe((await liftGoal()).toGo);
  reopen();
  noSignal();
  expect(figures(await askBoard())).toEqual(figures(board));
});

test("an older or newer prepared copy than the figures: Today says what Lift will", async () => {
  await openToday();
  // Another phone took the lift to 85; here only the prepare request got its answer.
  const item = { ...answer.items[0]!, marks: { ...marks, left_kg: "85.000", right_kg: "85.000" } };
  reopen();
  stubFetch({
    "GET /api/v1/progress/board": offline,
    "POST /api/v1/workouts/prepare": () => json({ ...answer, items: [item] }),
  });
  await prefetchPrepared(PLAN, ["w-a"]);
  const shown = await askBoard();
  expect(Number(shown.goal.to_go)).toBe((await liftGoal()).toGo);
  expect(shown.goal.next).toBe("90");
});

test("the 80 won offline: Today aims at the 90 like Lift, through the sync, counted once", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");

  // Still open: what is in memory changed with the workout, before anything is asked again.
  await expectSameAsLift(inMemory());
  await expectSameAsLift(await askBoard());
  // Opened again without signal.
  reopen();
  await expectSameAsLift(await askBoard());

  // Sent, and the phone has let go of the workout; no newer answer has arrived.
  await accepted(done);
  await onSynced();
  expect(await findResumable()).toBeNull();
  expect(await (await db()).count("sessions")).toBe(0);
  await expectSameAsLift(inMemory());
  await expectSameAsLift(await askBoard());
  reopen();
  await expectSameAsLift(await askBoard());

  // A fresh answer has it: exactly as the server says.
  const stack = foldOf(done).stack!;
  const counted: Board = {
    goal: { ...board.goal, next: "90", now: "80.000", to_go: "10.000", fraction: 0 },
    nearly: [],
    stacks: [stack],
    plates: [
      { family: "weight", value: "80", slug: RDL, name: "Romanian deadlift", won_on: "2026-12-16" },
    ],
    plates_total: 6,
  };
  server({ board: counted, prepared: withFolds(answer, [foldOf(done)]) });
  const fresh = await askBoard();
  expect(fresh).toEqual(counted);
  await expectSameAsLift(fresh);
  noSignal();
  reopen();
  expect(figures(await askBoard())).toEqual(figures(counted));
});

test("an answer from before the workout, received after it was sent, still gets it", async () => {
  await openToday();
  noSignal();
  await accepted(await workOut("80.000"));
  server(); // neither the board nor the prepared workout has it
  await expectSameAsLift(await askBoard());
});

test("a fresh answer that has the workout is not added to while the phone still holds it", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  await accepted(done);
  vi.setSystemTime(NOW + 10 * MIN);
  const listed: Board = { ...board, stacks: [foldOf(done).stack!], plates_total: 6 };
  const doneToday: Today = {
    ...today,
    workouts: [],
    week: [{ ...today.week[0]!, state: "done", done_on: "2026-12-16" }],
    done_this_week: 1,
  };
  server({ board: listed, today: doneToday });
  expect(await (await db()).count("sessions")).toBe(1);
  expect(await askBoard()).toEqual(listed);
  expect(await askToday()).toEqual(doneToday);
});

test("the board lists six workouts: an older one it leaves out is counted, with five it is not", async () => {
  await openToday();
  noSignal();
  await accepted(await workOut("80.000"));
  vi.setSystemTime(NOW + 7 * DAY);
  const newer = [17, 18, 19, 20, 21, 22].map((d) => ({
    session_id: `new-${d}`,
    date: `2026-12-${d}`,
    workout_name: "Day B",
    blocks: [false],
  }));
  server({ board: { ...board, stacks: newer, plates_total: 9 } });
  expect((await askBoard()).plates_total).toBe(9);
  server({ board: { ...board, stacks: newer.slice(1), plates_total: 9 } });
  expect((await askBoard()).plates_total).toBe(10);
});

test("figures asked while the finished workout is still being saved count it", async () => {
  await openToday();
  const workout = await preparedWorkout(PLAN, "w-a");
  let state = createWorkout({ sessionId: "s-1", planId: PLAN, prepared: workout });
  state = reduce(state, { type: "START" }, NOW);
  await saveChange(null, state);
  const before = state;
  state = reduce(state, { type: "ADJUST", field: "kg", value: "80.000" }, NOW + MIN);
  state = reduce(state, { type: "SET_DONE", setId: "x" }, NOW + 2 * MIN);

  const saving = saveChange(before, state); // not awaited: Finish and Today race
  await expectSameAsLift(await askBoard());
  await saving;
  await expectSameAsLift(inMemory());
});

test("a workout fixed, reopened or deleted is no longer counted as it was", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  const edit = { type: "SET_EDIT", setId: "s-1-set", values: { kg: "70.000" } } as const;
  const fixed = reduce(done, edit, NOW + 5 * MIN);
  await saveChange(done, fixed);
  expect(inMemory()).toMatchObject({ goal: { next: "80", to_go: "5" }, plates: [], plates_total: 5 });
  expect(inMemory()!.stacks).toHaveLength(1);

  const reopened = reduce(fixed, { type: "ADD_SET", setKey: "extra" }, NOW + 6 * MIN);
  await saveChange(fixed, reopened);
  expect(figures(inMemory())).toEqual(figures(board));
  expect((await askToday()).week[0]!.state).toBe("today");

  await saveChange(reopened, done);
  await expectSameAsLift(inMemory());
  stubFetch({
    "GET /api/v1/auth/me": offline,
    "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
  });
  await deleteSession("s-1");
  expect(figures(inMemory())).toEqual(figures(board));
});

test("a workout with only warm-ups adds nothing to the figures", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  const warmup = { ...done.sets["s-1-set"]!, kind: "warmup" as const, updatedAt: NOW + 5 * MIN };
  await saveChange(done, { ...done, sets: { [warmup.id]: warmup } });
  expect(figures(await askBoard())).toEqual(figures(board));
});

test("the figures for another workout, or none, are worked out from what was kept", async () => {
  await openToday();
  noSignal();
  const none = await askBoard(null);
  expect(none.goal).toMatchObject({ family: "workouts", now: "40", next: "50" });
  expect(none.nearly.map((lift) => [lift.slug, Number(lift.to_go)])).toEqual([
    [RDL, (await liftGoal()).toGo],
  ]);
  // Not prepared on this phone: Lift cannot open it either; the figures stay.
  expect(await askBoard({ planId: PLAN, workoutId: "w-z" })).toEqual(board);
});

test("both ids are asked for the workout shown, neither without one", async () => {
  const fetchMock = server();
  await askBoard();
  await askBoard(null);
  const urls = fetchMock.mock.calls.map(([url]) => String(url));
  expect(urls).toEqual([
    `/api/v1/progress/board?plan_id=${PLAN}&workout_id=w-a`,
    "/api/v1/progress/board",
  ]);
});

test("figures kept in kilos are not shown to someone who has changed to pounds", async () => {
  await openToday();
  noSignal();
  reopen({ units: "lb" });
  await expect(askBoard()).rejects.toThrow();
});

test("nothing kept, or a refusal by the server: an error, not an old answer", async () => {
  noSignal();
  await expect(askToday()).rejects.toThrow();
  await expect(askBoard()).rejects.toThrow();
  await openToday();
  const refuse = () => json({ error: { code: "plan_not_found" } }, 404);
  stubFetch({ "GET /api/v1/today": refuse, "GET /api/v1/progress/board": refuse });
  await expect(askToday()).rejects.toMatchObject({ code: "plan_not_found" });
  await expect(askBoard()).rejects.toMatchObject({ code: "plan_not_found" });
});

// ---- The workouts

test("a workout finished offline is done the same day, also once it is sent", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  const expected = {
    ...today,
    workouts: [],
    week: [{ ...today.week[0]!, state: "done", done_on: "2026-12-16" }],
    done_this_week: 1,
  };
  expect(client.getQueryData(todayQuery.queryKey)).toEqual(expected);
  await accepted(done);
  await findResumable();
  reopen();
  expect(await askToday()).toEqual(expected);

  // The server's answer after the sync counts it; the phone adds nothing.
  vi.setSystemTime(NOW + 10 * MIN);
  server({ today: expected as Today });
  expect(await askToday()).toEqual(expected);
});

test("an online answer from before the sync has the finished workout done too", async () => {
  await openToday();
  await workOut("80.000");
  expect((await askToday()).week[0]!.state).toBe("done"); // the server still says "today"
});

test("on the next day nothing is today's, and the workout can be chosen and started", async () => {
  await openToday();
  noSignal();
  reopen();
  vi.setSystemTime(NOW + DAY);
  const later = await askToday();
  expect(later).toMatchObject({ workouts: [], next: null });
  expect(later.week.map((w) => [w.workout_id, w.state])).toEqual([["w-a", "open"]]);
  expect(await preparedWorkout(PLAN, "w-a")).toEqual(answer);
});

test("the next day begins at the user's midnight, not at UTC's", async () => {
  vi.setSystemTime(Date.parse("2026-12-17T03:00:00Z"));
  reopen({ timezone: "America/New_York" }); // 22:00 on the 16th
  await openToday();
  noSignal();
  vi.setSystemTime(Date.parse("2026-12-17T04:59:00Z"));
  expect((await askToday()).workouts).toHaveLength(1);
  vi.setSystemTime(Date.parse("2026-12-17T05:00:00Z"));
  expect((await askToday()).workouts).toEqual([]);
});

test("on a later day only the workouts kept on the phone are listed; with none, an error", async () => {
  const both = { ...today, week: [...today.week, { ...today.week[0]!, workout_id: "w-b" }] };
  server({ today: both });
  await askToday();
  await prefetchPrepared(PLAN, ["w-a"]);
  noSignal();
  vi.setSystemTime(NOW + DAY);
  expect((await askToday()).week.map((w) => w.workout_id)).toEqual(["w-a"]);
  await (await db()).clear("prepared");
  await expect(askToday()).rejects.toThrow();
});

test("without a plan, a later day says so again", async () => {
  server({ today: { ...today, plan_id: null, workouts: [], week: [], next: null } });
  await askToday();
  noSignal();
  vi.setSystemTime(NOW + DAY);
  expect((await askToday()).plan_id).toBeNull();
});

test("Today kept by the previous version opens, and takes a workout finished after it", async () => {
  await openToday();
  await setMeta("today", keptToday);
  await (await db()).delete("meta", "board");
  noSignal();
  reopen();
  expect(await askToday()).toEqual(keptToday.today);
  await workOut("80.000");
  expect((await askToday()).week[0]!.state).toBe("done");
  expect(await getMeta("board")).toBeUndefined(); // no figures were kept: none are made up
});

test("someone else signing in clears Today, its figures and the prepared workouts", async () => {
  await openToday();
  noSignal();
  await workOut("80.000");
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  expect(await getMeta("board")).toBeDefined();
  stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, id: "someone-else" }) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  const store = await db();
  expect(await store.getAllKeys("meta")).toEqual(["me"]);
  for (const name of ["prepared", "sessions", "sets"] as const) {
    expect(await store.count(name)).toBe(0);
  }
});
