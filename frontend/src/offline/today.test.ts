// Today and its figures without signal, through the app's own queries and storage: kept answers,
// workouts finished offline, the sync, and the day after. "The same to go as Lift" is always
// checked against `liftPlate`, the function Lift draws its plate from. Invented data.
import { QueryClient } from "@tanstack/react-query";

import { ME_KEY, setQueryClient } from "../api/client";
import {
  boardQuery,
  type Board,
  deleteAccount,
  deleteSession,
  meQuery,
  signOut,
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
import { userDeleted } from "../test/deletes";
import { setMeta } from "../test/meta";
import { fakeMe, json, onItsWay, stubFetch } from "../test/render";
import { serverHas } from "../test/syncServer";
import { exerciseItem, prepared, preparedItem, repsSet } from "../test/workoutFixtures";
import { cachedPrepared, db, getMeta, rememberUser } from "./db";
import keptToday from "./kept/today.json";
import { currentSessionId, inTurn, settleSet } from "./queue";
import { onSynced, syncNow } from "./sync";
import { refreshShown } from "./today";
import { OWNERS_GIVEN } from "./upgrade";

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
  done_sessions: [],
  rotated_from: null,
  active_session_id: null,
  unseen_agent_changes: [],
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
  let state = createWorkout({ owner: fakeMe.id, sessionId, planId: PLAN, prepared: workout });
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
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-look", planId: PLAN, prepared: workout });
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
  await serverHas(state);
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

/** Let what is under way go on: requests start, answers are kept. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

const inMemory = () => client.getQueryData(boardQuery(chosen).queryKey);

test("before anything is finished Today says what Lift says, with and without signal", async () => {
  await openToday();
  const online = await askBoard();
  expect(figures(online)).toEqual(figures(board));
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
  await prefetchPrepared(PLAN, ["w-a"]);
  const fresh = await askBoard();
  expect(figures(fresh)).toEqual(figures(counted));
  await expectSameAsLift(fresh);
  noSignal();
  reopen();
  expect(figures(await askBoard())).toEqual(figures(counted));
});

test("answers worked out before the sync and received after it still get the workout", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  const [oldBoard, oldPrepared] = [onItsWay(board), onItsWay(answer)];
  stubFetch({
    "GET /api/v1/progress/board": oldBoard.answer,
    "POST /api/v1/workouts/prepare": oldPrepared.answer,
  });
  reopen();
  const asked = [askBoard(), preparedWorkout(PLAN, "w-a")] as const;
  await Promise.all([oldBoard.asked, oldPrepared.asked]);
  await accepted(done);
  expect(await findResumable()).toBeNull(); // the phone has let go of it
  oldPrepared.arrive();
  await asked[1];
  oldBoard.arrive();
  await expectSameAsLift(await asked[0]);
  noSignal();
  reopen();
  await expectSameAsLift(await askBoard());
});

test("a fresh answer that has the workout is not added to while the phone still holds it", async () => {
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  await accepted(done);
  vi.setSystemTime(NOW + 10 * MIN);
  // The server's own figures, with the lift at 80.
  const listed: Board = {
    ...board,
    goal: { ...board.goal, next: "90", now: "80.000", to_go: "10.000", fraction: 0 },
    stacks: [foldOf(done).stack!],
    plates_total: 6,
  };
  const doneToday: Today = {
    ...today,
    workouts: [],
    week: [{ ...today.week[0]!, state: "done", done_on: "2026-12-16" }],
    done_this_week: 1,
    done_sessions: ["s-1"],
  };
  server({ board: listed, today: doneToday });
  expect(await (await db()).count("sessions")).toBe(1);
  expect(figures(await askBoard())).toEqual(figures(listed));
  expect(await askToday()).toEqual(doneToday);
});

test("an answer asked after the workout was sent has the last word, also if it leaves it out", async () => {
  await openToday();
  noSignal();
  await accepted(await workOut("80.000")); // then deleted on another phone, or older than the list
  await findResumable();
  server({ board: { ...board, plates_total: 9 } });
  expect((await askBoard()).plates_total).toBe(9);
  expect((await askToday()).done_this_week).toBe(0);
  noSignal();
  reopen();
  expect((await askBoard()).plates_total).toBe(9);
  expect((await askToday()).done_this_week).toBe(0);
});

test("an answer asked before a newer one, but received after it, is not kept", async () => {
  await openToday();
  const old = [onItsWay(today), onItsWay(board)] as const;
  stubFetch({ "GET /api/v1/today": old[0].answer, "GET /api/v1/progress/board": old[1].answer });
  const late = [askToday(), askBoard()] as const;
  await Promise.all([old[0].asked, old[1].asked]);
  reopen(); // the first requests are still on their way
  server({ today: { ...today, done_this_week: 4 }, board: { ...board, plates_total: 9 } });
  await askToday();
  await askBoard();
  old[0].arrive();
  old[1].arrive();
  // Whoever still waits for the late ones gets what is newest.
  expect((await late[0]).done_this_week).toBe(4);
  expect((await late[1]).plates_total).toBe(9);
  noSignal();
  reopen();
  expect((await askToday()).done_this_week).toBe(4);
  expect((await askBoard()).plates_total).toBe(9);
});

test("figures asked while the finished workout is still being saved count it", async () => {
  await openToday();
  const workout = await preparedWorkout(PLAN, "w-a");
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: PLAN, prepared: workout });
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
  await rememberUser(fakeMe);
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
    "GET /api/v1/auth/me": () => json(fakeMe),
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
  expect(figures(await askBoard({ planId: PLAN, workoutId: "w-z" }))).toEqual(figures(board));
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
  const counted = { ...expected, done_sessions: ["s-1"] };
  server({ today: counted as Today });
  expect(await askToday()).toEqual(counted);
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
  expect(await askToday()).toMatchObject(keptToday.today);
  await workOut("80.000");
  expect((await askToday()).week[0]!.state).toBe("done");
  expect(await getMeta("board")).toBeUndefined(); // no figures were kept: none are made up
});

test("someone else signing in clears Today, its figures and the prepared workouts", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  await openToday();
  noSignal();
  await workOut("80.000");
  expect(await getMeta("board")).toBeDefined();
  stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, id: "someone-else" }) });
  await client.fetchQuery({ ...meQuery, staleTime: 0 });
  const store = await db();
  expect(await store.getAllKeys("meta")).toEqual(["me", OWNERS_GIVEN]);
  for (const name of ["prepared", "sessions", "sets"] as const) {
    expect(await store.count(name)).toBe(0);
  }
});

// ---- What a Today answer counts, by the ids it names

const rotation: Today = {
  ...today,
  workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3600, reason: "next_in_rotation" }],
  week: ["w-a", "w-b"].map((id) => ({
    workout_id: id,
    name: id === "w-a" ? "Day A" : "Day B",
    weekday: null,
    predicted_s: 3600,
    state: "open",
    done_on: null,
  })),
  next: null,
};
const plans = {
  weekdays: {
    before: today,
    counted: {
      ...today,
      workouts: [],
      week: [{ ...today.week[0]!, state: "done" as const, done_on: "2026-12-16" }],
      done_this_week: 1,
      done_sessions: ["s-1"],
    },
  },
  rotation: {
    before: rotation,
    counted: {
      ...rotation,
      workouts: [{ ...rotation.workouts[0]!, workout_id: "w-b", name: "Day B" }],
      done_this_week: 1,
      done_sessions: ["s-1"],
      rotated_from: { session_id: "s-1", started_at: "2026-12-16T18:00:00Z" },
    },
  },
};
/** What the user sees of it: the count, what is offered, what is done. */
const seen = (shown: Today | undefined) => ({
  count: shown!.done_this_week,
  offered: shown!.workouts.map((w) => w.workout_id),
  done: shown!.week.filter((w) => w.state === "done").map((w) => w.workout_id),
});
const shownToday = () => client.getQueryData(todayQuery.queryKey);
const again = async () => {
  noSignal();
  reopen();
  return seen(await askToday());
};

describe.each(Object.entries(plans))("the ids of a Today answer, %s", (_, { before, counted }) => {
  async function keepAnswer(body: Today) {
    server({ today: body });
    await askToday();
    await prefetchPrepared(PLAN, ["w-a", "w-b"]);
    noSignal();
  }

  /** Finished, sent, and in the kept answer; the phone has let go of it. */
  async function countedAnswer(): Promise<WorkoutState> {
    await keepAnswer(before);
    const done = await workOut("80.000");
    await accepted(done);
    await findResumable();
    await keepAnswer(counted);
    expect(seen(await askToday())).toEqual(seen(counted));
    return done;
  }

  test("an old answer that arrives after the sync does not offer it again", async () => {
    await keepAnswer(before);
    const done = await workOut("80.000");
    const old = onItsWay(before);
    stubFetch({ "GET /api/v1/today": old.answer });
    const asked = askToday();
    await old.asked;
    await accepted(done);
    await findResumable();
    old.arrive();
    expect(seen(await asked)).toEqual(seen(counted));
    expect(await again()).toEqual(seen(counted));
  });

  test("opened again after it was counted, it is not counted twice", async () => {
    const done = await countedAnswer();
    await saveChange(null, done); // as WorkoutScreen does with a workout read from the server
    expect(seen(shownToday())).toEqual(seen(counted));
    expect(await again()).toEqual(seen(counted));
    server({ today: counted });
    expect(seen(await askToday())).toEqual(seen(counted));
  });

  test("fixed after it was counted, it is still counted once", async () => {
    const done = await countedAnswer();
    await saveChange(null, done);
    const edit = { type: "SET_EDIT", setId: "s-1-set", values: { kg: "70.000" } } as const;
    await saveChange(done, reduce(done, edit, NOW + 5 * MIN));
    expect(seen(shownToday())).toEqual(seen(counted));
    expect(await again()).toEqual(seen(counted));
  });

  test("reopened it is not done and nothing is offered as today's; finished again, once", async () => {
    const done = await countedAnswer();
    const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, NOW + 6 * MIN);
    await saveChange(done, reopened);
    const open = { count: 0, offered: [], done: [] };
    expect(seen(shownToday())).toEqual(open);
    server({ today: counted }); // the server has not heard of it yet
    expect(seen(await askToday())).toEqual(open);
    expect(await again()).toEqual(open);

    const refinished = reduce(reopened, { type: "FINISH" }, NOW + 9 * MIN);
    await saveChange(reopened, refinished);
    expect(seen(shownToday())).toEqual(seen(counted));
    server({ today: counted });
    expect(seen(await askToday())).toEqual(seen(counted));
    expect(await again()).toEqual(seen(counted));
  });

  test("reopened, sent, then finished on another phone: the answer that names it is right", async () => {
    const done = await countedAnswer();
    const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, NOW + 6 * MIN);
    await saveChange(done, reopened);
    await accepted(reopened);
    server({ today: counted });
    expect(seen(await askToday())).toEqual(seen(counted));
  });

  /** Started and sent from here, then changed here without signal: still active on this phone. */
  async function unsentChange(): Promise<WorkoutState> {
    await keepAnswer(before);
    let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: PLAN, prepared: answer });
    state = reduce(state, { type: "START" }, NOW);
    await saveChange(null, state);
    await accepted(state);
    const changed = reduce(state, { type: "ADD_SET", setKey: "extra" }, NOW + MIN);
    await saveChange(state, changed);
    return changed;
  }

  test("finished on another device while a change here waits to be sent, it is done", async () => {
    const state = await unsentChange();
    // Every answer counts it: the figures stay the server's too.
    const stack = {
      session_id: "s-1",
      date: "2026-12-16",
      workout_name: "Day A",
      blocks: [true],
    };
    const listed: Board = { ...board, stacks: [stack], plates_total: 6 };
    const total = { ...answer, totals: { ...answer.totals!, workouts: 41 } };
    server({ today: counted, board: listed, prepared: total });
    reopen();
    expect(seen(await askToday())).toEqual(seen(counted));
    expect((await askBoard()).plates_total).toBe(6);
    expect((await askBoard()).stacks).toHaveLength(1);
    expect((await preparedWorkout(PLAN, "w-a")).totals!.workouts).toBe(41);
    expect(await again()).toEqual(seen(counted));
    // A further change here does not take it out either.
    await saveChange(state, reduce(state, { type: "ADD_SET", setKey: "more" }, NOW + 2 * MIN));
    expect(await again()).toEqual(seen(counted));
    expect((await askBoard()).plates_total).toBe(6);
    expect((await preparedWorkout(PLAN, "w-a")).totals!.workouts).toBe(41);
  });

  test("an answer asked before a reopening was sent, and received after, does not count it", async () => {
    const done = await countedAnswer();
    await saveChange(null, done);
    await accepted(done);
    const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, NOW + 6 * MIN);
    await saveChange(done, reopened);
    const old = onItsWay(counted);
    stubFetch({ "GET /api/v1/today": old.answer });
    const asked = askToday();
    await old.asked;
    await accepted(reopened);
    old.arrive();
    expect(seen(await asked)).toEqual({ count: 0, offered: [], done: [] });
  });

  test("reopened while its finish was being sent: taken out, and offered to resume", async () => {
    await keepAnswer(before);
    const done = await workOut("80.000");
    const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, NOW + 6 * MIN);
    await saveChange(done, reopened);
    await accepted(done); // the answer to the finish, which this phone has moved on from
    server({ today: counted });
    expect(seen(await askToday())).toEqual({ count: 0, offered: [], done: [] });
    stubFetch({ "GET /api/v1/sessions/s-1": () => json({ status: "finished" }) });
    expect(await findResumable()).toBe("s-1");
  });

  test("deleted after it was counted: out at once, and the fresh answer is asked for", async () => {
    await rememberUser(fakeMe);
    await countedAnswer();
    const old = onItsWay(counted); // asked before the delete, received after it
    stubFetch({ "GET /api/v1/today": old.answer });
    const asked = askToday();
    await old.asked;
    const fresh = onItsWay(before);
    stubFetch({
      "GET /api/v1/auth/me": () => json(fakeMe),
      "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
      "GET /api/v1/today": fresh.answer,
      "GET /api/v1/progress/board": offline,
      "POST /api/v1/workouts/prepare": offline,
    });
    await deleteSession("s-1");
    const gone = { count: 0, offered: [], done: [] };
    expect(seen(shownToday())).toEqual(gone);
    await fresh.asked;
    old.arrive();
    void asked.catch(() => undefined);
    await tick();
    expect(seen(shownToday())).toEqual(gone);
    fresh.arrive();
    await vi.waitFor(() => expect(seen(shownToday())).toEqual(seen(before)));
    expect(await again()).toEqual(seen(before));
  });

  test("a record of the previous version may count too much, never too little", async () => {
    await keepAnswer(before);
    const done = await workOut("80.000");
    await accepted(done);
    const old: Record<string, unknown> = { ...before };
    delete old.done_sessions;
    delete old.rotated_from;
    await setMeta("today", { date: "2026-12-16", today: old });
    await findResumable(); // Today opens: the sent workout is let go
    expect(await again()).toEqual(seen(counted));
  });
});

test("a workout given a new id by the sync is counted once, also when fixed under the old one", async () => {
  await rememberUser(fakeMe);
  await openToday();
  noSignal();
  const done = await workOut("80.000");
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "GET /api/v1/sessions/s-1": offline,
    // The id is taken: the workout gets a new one, which is refused for now.
    "POST /api/v1/sync": () =>
      json({ accepted_ids: [], rejected: [{ id: "s-1", code: "id_conflict", detail: null }], sessions: [] }),
  });
  await syncNow();
  noSignal();
  const newId = await currentSessionId("s-1");
  expect(newId).not.toBe("s-1");
  await saveChange(done, reduce(done, { type: "SET_EDIT", setId: "s-1-set", values: { reps: 5 } }, NOW + 5 * MIN));
  expect((await askToday()).done_this_week).toBe(1);
  const shown = await askBoard();
  expect(shown.stacks.map((s) => s.session_id)).toEqual([newId]);
  expect(shown.plates_total).toBe(6);
  expect((await preparedWorkout(PLAN, "w-a")).totals!.workouts).toBe(41);

  // An answer that has it under the new id.
  server({ today: { ...plans.weekdays.counted, done_sessions: [newId] } });
  expect((await askToday()).done_this_week).toBe(1);
});

// ---- Signing out with answers on their way

describe("answers on their way when the device is cleared", () => {
  const empty = async () => {
    const store = await db();
    return [await store.getAllKeys("meta"), await store.count("prepared")];
  };

  test.each(["sign-out", "account deletion"])("%s: none is kept", async (how) => {
    await openToday();
    const late = [onItsWay(today), onItsWay(board), onItsWay(answer)] as const;
    stubFetch({
      "GET /api/v1/today": late[0].answer,
      "GET /api/v1/progress/board": late[1].answer,
      "POST /api/v1/workouts/prepare": late[2].answer,
      "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
      "DELETE /api/v1/me": () => new Response(null, { status: 204 }),
    });
    reopen();
    const asked = Promise.allSettled([askToday(), askBoard(), preparedWorkout(PLAN, "w-a")]);
    await Promise.all(late.map((one) => one.asked));
    await (how === "sign-out" ? signOut() : deleteAccount(fakeMe.email));
    for (const one of late) one.arrive();
    await asked;
    await tick();
    expect(await empty()).toEqual([[OWNERS_GIVEN], 0]);
  });

  test("a finished workout being counted when the device is cleared leaves nothing", async () => {
    await openToday();
    noSignal();
    const working = workOut("80.000");
    await tick();
    await working;
    const { clearOfflineData } = await import("./db");
    const again = workOut("90.000", "s-2").catch(() => undefined);
    await clearOfflineData();
    await again;
    expect((await empty())[0]).not.toContain("board");
    expect((await empty())[0]).not.toContain("today");
  });

  test("answers of nobody known go when someone signs in", async () => {
    await openToday();
    await (await db()).delete("meta", "me");
    stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
    await client.fetchQuery({ ...meQuery, staleTime: 0 });
    expect(await empty()).toEqual([["me", OWNERS_GIVEN], 0]);
  });
});

test("figures asked before a delete and received after it are not kept", async () => {
  await rememberUser(fakeMe);
  await openToday();
  noSignal();
  await accepted(await workOut("80.000"));
  const listed: Board = { ...board, plates_total: 6 };
  const old = onItsWay(listed);
  stubFetch({
    "GET /api/v1/progress/board": old.answer,
    "GET /api/v1/auth/me": () => json(fakeMe),
    "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
    "GET /api/v1/today": offline,
    "POST /api/v1/workouts/prepare": offline,
  });
  reopen();
  const asked = askBoard().catch(() => undefined);
  await old.asked;
  await deleteSession("s-1");
  old.arrive();
  await asked;
  noSignal();
  reopen();
  expect((await askBoard()).plates_total).toBe(5);
});

test("figures asked before a delete that waits for the server are not kept either", async () => {
  await rememberUser(fakeMe);
  await openToday();
  await accepted(await workOut("80.000"));
  const old = onItsWay({ ...board, plates_total: 6 });
  stubFetch({ "GET /api/v1/progress/board": old.answer, "GET /api/v1/auth/me": offline });
  reopen();
  const asked = askBoard();
  await old.asked;
  await deleteSession("s-1");
  old.arrive();
  expect((await asked).plates_total).toBe(5);
});

test("figures shown again wait for what is being kept, so older ones never cover newer", async () => {
  await openToday();
  const kept = (await getMeta<{ board: Board }>("board"))!;
  void inTurn(async () => {
    await tick();
    await setMeta("board", { ...kept, board: { ...board, plates_total: 9 } });
  });
  await refreshShown();
  expect(client.getQueryData<Board>(boardQuery(chosen).queryKey)!.plates_total).toBe(9);
});

test("a prepared workout asked before a newer one, but received after it, is not kept", async () => {
  const old = onItsWay(answer);
  stubFetch({ "POST /api/v1/workouts/prepare": old.answer });
  const late = preparedWorkout(PLAN, "w-a");
  await old.asked;
  reopen();
  const newer = { ...answer, totals: { ...answer.totals!, workouts: 44 } };
  stubFetch({ "POST /api/v1/workouts/prepare": () => json(newer) });
  await preparedWorkout(PLAN, "w-a");
  old.arrive();
  expect((await late).totals!.workouts).toBe(44);
  noSignal();
  reopen();
  expect((await preparedWorkout(PLAN, "w-a")).totals!.workouts).toBe(44);
});

test("a workout deleted here that Today names as active again can be saved again", async () => {
  await openToday();
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: PLAN, prepared: answer });
  state = reduce(state, { type: "START" }, NOW);
  await saveChange(null, state);
  await inTurn(() => userDeleted("s-1"));
  await expect(saveChange(null, state)).rejects.toThrow();

  server({ today: { ...today, active_session_id: "s-1" } }); // the tablet created it again
  await askToday();

  await saveChange(null, state);
  expect(await (await db()).getAllKeys("sessions")).toEqual(["s-1"]);
});

test.each(["heard of", "not heard of"])(
  "a workout deleted here, back on the server, and only named as the last of the rotation: Today offers the next (the delete was %s)",
  async (heard) => {
    await rememberUser(fakeMe);
    await openToday();
    await accepted(await workOut("80.000"));
    stubFetch({
      "GET /api/v1/auth/me": () => json(fakeMe),
      "DELETE /api/v1/sessions/s-1": () => new Response(null, { status: 204 }),
      "GET /api/v1/today": heard === "heard of" ? () => json(today) : offline,
    });
    await deleteSession("s-1");
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));

    vi.setSystemTime(NOW + 7 * DAY); // no other answer until next week
    reopen();
    const rotated_from = { session_id: "s-1", started_at: "2026-12-16T18:00:00Z" };
    server({ today: { ...today, rotated_from } });
    expect((await askToday()).workouts.map((w) => w.workout_id)).toEqual(["w-a"]);
  },
);

test("a Today asked for before the delete does not undo it", async () => {
  await openToday();
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: PLAN, prepared: answer });
  state = reduce(state, { type: "START" }, NOW);
  await saveChange(null, state);
  const late = onItsWay({ ...today, active_session_id: "s-1" });
  stubFetch({ "GET /api/v1/today": late.answer });
  const asking = askToday();
  await late.asked;
  await inTurn(() => userDeleted("s-1"));
  late.arrive();
  await asking;

  await expect(saveChange(null, state)).rejects.toThrow();
});

describe("after a save of a finished workout failed", () => {
  afterEach(() => vi.restoreAllMocks());

  const failed = async (saving: () => Promise<void>) => {
    const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await saving().catch(() => undefined);
    full.mockRestore();
  };
  const counted = async () =>
    (await cachedPrepared(PLAN, "w-a"))!.totals!.workouts - answer.totals!.workouts;
  const add = (state: WorkoutState) =>
    reduce(state, { type: "ADD_SET", setKey: "extra" }, NOW + 5 * MIN);

  /** Finished here and on the server; then Finish saves it whole again, and that fails. */
  async function finishedThenFailed() {
    await openToday();
    const done = await workOut("80.000");
    await serverHas(done);
    await settleSet("s-1-set", { stamp: done.sets["s-1-set"]!.updatedAt, sessionId: "s-1" }, {
      failed: null,
      dropPain: false,
    });
    expect(await counted()).toBe(1);
    await failed(() => saveChange(null, done));
    return done;
  }
  const serverHasItFinished = () =>
    stubFetch({ "GET /api/v1/sessions/s-1": () => json({ id: "s-1", status: "finished" }) });

  test("reopened: Today offers it and does not count it", async () => {
    const done = await finishedThenFailed();
    await saveChange(done, add(done));

    expect(await counted()).toBe(0);
    serverHasItFinished();
    expect(await findResumable()).toBe("s-1");
  });

  test("reopened, and that save fails too: the same once a later one works", async () => {
    const done = await finishedThenFailed();
    const reopened = add(done);
    await failed(() => saveChange(done, reopened));
    const later = reduce(reopened, { type: "ADJUST", field: "reps", value: 5 }, NOW + 6 * MIN);
    await saveChange(reopened, later);

    expect(await counted()).toBe(0);
    serverHasItFinished();
    expect(await findResumable()).toBe("s-1");
  });

  test("a set fixed: its new figures are the ones counted", async () => {
    const done = await finishedThenFailed();
    const values = { kg: "90.000", reps: 6, duration_s: null, distance_m: null };
    await saveChange(done, reduce(done, { type: "SET_EDIT", setId: "s-1-set", values }, NOW + 5 * MIN));

    expect(await counted()).toBe(1);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.volume_kg).toBe("5540.000");
  });
});
