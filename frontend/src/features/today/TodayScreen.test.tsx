import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { Today } from "../../api/queries";
import { ask } from "../../offline/asks";
import { allPrepared, cachedPrepared, cachePrepared, keepOnlyPrepared, rememberUser } from "../../offline/db";
import { listWorkouts, loadSession } from "../../offline/queue";
import { userDate } from "../../offline/today";
import { setMeta } from "../../test/meta";
import { fakeMe, json, onItsWay, renderScreen, stubFetch } from "../../test/render";
import { serverHas, taken } from "../../test/syncServer";
import { agentChange } from "../../test/agentChanges";
import { boardAnswer } from "../../test/todayFixtures";
import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { syncer } from "../../offline/sync";
import { createWorkout, reduce, type WorkoutState } from "../workout/workoutMachine";
import { saveChange } from "../workout/workoutStore";
import { TodayScreen } from "./TodayScreen";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

const planOut = {
  id: PLAN_ID,
  is_active: true,
  revision_id: "00000000-0000-4000-8000-0000000000aa",
  prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
  document: {
    name: "Invented plan",
    notes: "",
    schedule: "weekdays",
    workouts: [
      {
        id: "w-a",
        name: "Day A",
        notes: "",
        weekday: 0,
        sections: [
          {
            id: "s-1",
            name: null,
            items: [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)])],
          },
        ],
      },
      { id: "w-b", name: "Day B", notes: "", weekday: 2, sections: [] },
      { id: "w-c", name: "Day C", notes: "", weekday: 4, sections: [] },
    ],
  },
};

const benchOnly = prepared(
  [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)])],
  [preparedItem("i-1", "bench_press", "Bench press")],
);

type WeekWorkout = Today["week"][number];
const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";

// Wednesday 16 December 2026: Day A on Monday, Day B on Wednesday, Day C on Friday.
const dayA = (state: WeekWorkout["state"], done_on: string | null = null): WeekWorkout => ({
  workout_id: "w-a",
  name: "Day A",
  weekday: 0,
  predicted_s: 3720,
  state,
  done_on,
});
const dayB = (state: WeekWorkout["state"], done_on: string | null = null): WeekWorkout => ({
  workout_id: "w-b",
  name: "Day B",
  weekday: 2,
  predicted_s: 3480,
  state,
  done_on,
});
const dayC: WeekWorkout = {
  workout_id: "w-c",
  name: "Day C",
  weekday: 4,
  predicted_s: 2640,
  state: "upcoming",
  done_on: null,
};
const toFriday = { workout_id: "w-c", date: "2026-12-18" };

function answer(parts: Partial<Today>): Today {
  return {
    plan_id: PLAN_ID,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
    unseen_agent_changes: [],
    ...parts,
  };
}

const noFigures = () =>
  json(boardAnswer({ nearly: [], stacks: [], plates: [], plates_total: 0 }));

function renderToday(today: Today) {
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(today),
    "POST /api/v1/workouts/prepare": () => json(benchOnly),
    "GET /api/v1/progress/board": noFigures,
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(planOut),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-b", workout_name: "Day B" }),
  });
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return { ...result, fetchMock };
}

test("shows today's workout with its predicted time, the week and what is in it", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day A" })).toBeVisible();
  expect(screen.getByText(/62 min/)).toBeVisible();
  expect(screen.getByText("Day B is Wednesday.")).toBeVisible();
  expect(await screen.findByText("Bench press")).toBeVisible();
  expect(screen.getByText("50 × 8")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toHaveClass("button--primary");
  expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
});

test("a waiting workout is offered by its name, ready when you are", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "waiting" }],
      week: [dayA("open"), dayB("waiting"), dayC],
      next: toFriday,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByText(/^Ready when you are\. .*58 min/)).toBeVisible();
  expect(screen.getByText("Day C is Friday.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toHaveClass("button--primary");
});

test("with nothing planned today, the next workout can be started now", async () => {
  const user = userEvent.setup();
  const { router } = renderToday(
    answer({
      week: [dayA("done", "2026-12-14"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 2,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Next is Day C" })).toBeVisible();
  expect(screen.getByText(/^Friday\. .*44 min/)).toBeVisible();
  expect(screen.getByText("Day A and Day B done.")).toBeVisible();
  const start = screen.getByRole("button", { name: "Start it now" });
  expect(start).toHaveClass("button--secondary");
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();

  await user.click(start);

  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

describe("Adjust", () => {
  const offered = answer({
    workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
    week: [dayA("today"), dayB("upcoming"), dayC],
    next: { workout_id: "w-b", date: "2026-12-16" },
  });

  test("is beside Start, and starts the workout as adjusted", async () => {
    const user = userEvent.setup();
    const { router, fetchMock } = renderToday(offered);
    await user.click(await screen.findByRole("button", { name: "Adjust" }));
    const sheet = screen.getByRole("dialog", { name: "Adjust today" });
    await user.click(within(sheet).getByRole("switch", { name: "Bench press" }));
    expect(within(sheet).getByRole("button", { name: "Start workout" })).toBeDisabled();
    await user.click(within(sheet).getByRole("switch", { name: "Bench press" }));
    await user.click(within(sheet).getByRole("button", { name: "Start workout" }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
    // It starts from the copy that was adjusted, not from another answer. Only this workout counts:
    // the others of the plan are prepared in the background, at any moment.
    const asked = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).includes("prepare") && String(init?.body).includes('"workout_id":"w-a"'),
    );
    expect(asked).toHaveLength(1);
  });

  test("a start that fails is said in the sheet, which stays open", async () => {
    const user = userEvent.setup();
    const { router } = renderToday(offered);
    await user.click(await screen.findByRole("button", { name: "Adjust" }));
    const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const sheet = screen.getByRole("dialog", { name: "Adjust today" });
    await user.click(within(sheet).getByRole("button", { name: "Start workout" }));
    expect(await within(sheet).findByRole("alert")).toBeVisible();
    expect(router.state.location.pathname).toBe("/screen");
    full.mockRestore();
  });

  test("a tablet turned while the sheet is open: it stays, with its switches", async () => {
    let wide = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: wide && query.includes("900px"),
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    const user = userEvent.setup();
    renderToday(offered);
    await user.click(await screen.findByRole("button", { name: "Adjust" }));
    await user.click(screen.getByRole("switch", { name: "Bench press" }));
    act(() => {
      wide = true;
      listeners.forEach((changed) => changed());
    });
    const sheet = screen.getByRole("dialog", { name: "Adjust today" });
    expect(within(sheet).getByRole("switch", { name: "Bench press" })).not.toBeChecked();
    vi.unstubAllGlobals();
  });

  test("a second tap on Start in the sheet starts one workout", async () => {
    const user = userEvent.setup();
    const { router } = renderToday(offered);
    await user.click(await screen.findByRole("button", { name: "Adjust" }));
    const sheet = screen.getByRole("dialog", { name: "Adjust today" });
    await user.dblClick(within(sheet).getByRole("button", { name: "Start workout" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
    expect(await listWorkouts()).toHaveLength(1);
  });

  test("is beside Start it now", async () => {
    renderToday(answer({ week: [dayA("done", "2026-12-14"), dayC], next: toFriday }));
    expect(await screen.findByRole("button", { name: "Adjust" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Start it now" })).toBeVisible();
  });

  test("is not there with Resume", async () => {
    renderToday({ ...offered, active_session_id: SESSION_ID });
    expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
    await screen.findByText("Bench press");
    expect(screen.queryByRole("button", { name: "Adjust" })).not.toBeInTheDocument();
  });

  test("is not there without a workout to start", async () => {
    renderToday(answer({}));
    expect(await screen.findByText("No workouts yet")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Adjust" })).not.toBeInTheDocument();
  });
});

test("resuming with nothing offered: the session is the title, and the next is still said", async () => {
  renderToday(
    answer({
      week: [dayA("done", "2026-12-14"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 2,
      done_sessions: [],
      rotated_from: null,
      active_session_id: SESSION_ID,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByText(/58 min/)).toBeVisible();
  expect(screen.getByText("Day A and Day B done. Day C is Friday.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.queryByText(/Ready when you are/)).not.toBeInTheDocument();
});

test("a workout in progress: its name is the title and the button resumes it", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
      active_session_id: SESSION_ID,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume" })).toHaveClass("button--primary");
  expect(screen.queryByText(/Ready when you are/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();
});

test("Other day lists the week, and choosing a workout starts it", async () => {
  const user = userEvent.setup();
  const { router } = renderToday(
    answer({
      workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "weekday" }],
      week: [dayA("done", "2026-12-14"), dayB("today"), dayC],
      next: toFriday,
      done_this_week: 1,
    }),
  );

  await user.click(await screen.findByRole("button", { name: "Other day" }));
  const sheet = screen.getByRole("dialog", { name: "Other day" });
  expect(within(sheet).getByText("Today, 58 minutes")).toBeVisible();
  expect(within(sheet).getByText("Friday, 44 minutes")).toBeVisible();
  expect(within(sheet).getByText("Done on Monday. Do it again, 62 minutes")).toBeVisible();

  await user.click(within(sheet).getByRole("button", { name: /Day A/ }));

  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

test("a plan with no workouts says so and leads to the plan", async () => {
  renderToday(answer({}));

  expect(await screen.findByRole("heading", { name: "No workouts yet" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open the plan" })).toHaveAttribute(
    "href",
    `/plan/${PLAN_ID}`,
  );
});

test("prepares every workout of the plan ahead, for starting without signal", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
    }),
  );

  await vi.waitFor(async () => {
    expect(await cachedPrepared(PLAN_ID, "w-a")).toEqual(benchOnly);
    expect(await cachedPrepared(PLAN_ID, "w-b")).toEqual(benchOnly);
    expect(await cachedPrepared(PLAN_ID, "w-c")).toEqual(benchOnly);
  });
});

test("workouts no longer in the plan are dropped from the phone", async () => {
  await cachePrepared(PLAN_ID, "w-gone", benchOnly, await ask());
  await cachePrepared("another-plan", "w-a", benchOnly, await ask());
  renderToday(answer({ week: [dayA("open"), dayB("open"), dayC], next: toFriday }));

  await vi.waitFor(async () => {
    expect(await cachedPrepared(PLAN_ID, "w-c")).toEqual(benchOnly);
    expect(await allPrepared(null)).toHaveLength(3);
  });
  expect(await cachedPrepared(PLAN_ID, "w-gone")).toBeNull();
});

const wednesday = answer({
  workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "weekday" }],
  week: [dayA("done", "2026-12-14"), dayB("today"), dayC],
  next: toFriday,
  done_this_week: 1,
});

/** No signal at all: every request fails. */
function renderOffline() {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return result;
}

test("on a later day without signal: choose a workout, and it starts", async () => {
  const user = userEvent.setup();
  for (const id of ["w-a", "w-b", "w-c"]) await cachePrepared(PLAN_ID, id, benchOnly, await ask());
  await setMeta("today", { date: userDate(Date.now() - 24 * 3_600_000), today: wednesday });
  const { router } = renderOffline();

  expect(await screen.findByRole("heading", { name: "Choose a workout" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  const rows = screen.getAllByRole("button", { name: /^Day/ });
  expect(rows.map((row) => row.textContent)).toEqual([
    "Day AMonday, 62 minutes",
    "Day BWednesday, 58 minutes",
    "Day CFriday, 44 minutes",
  ]);
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();

  await user.click(rows[1]!);
  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

test("without signal and with nothing kept: the error screen", async () => {
  renderOffline();
  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByText("Choose a workout")).not.toBeInTheDocument();
});

test("the app left open past midnight stops calling yesterday's workout today's", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-16T20:00:00Z") });
  try {
    renderToday(wednesday);
    expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();

    // Only this one is on the phone, so only this one can start whatever the network does.
    await vi.waitFor(async () => expect(await allPrepared(null)).toHaveLength(3));
    await keepOnlyPrepared(PLAN_ID, ["w-b"]);
    vi.stubGlobal("fetch", () => new Promise(() => {})); // the network hangs
    vi.setSystemTime(Date.parse("2026-12-17T07:00:00Z"));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));

    expect(screen.getByRole("heading", { name: "Choose a workout" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Day/ })).toHaveLength(1));
  } finally {
    vi.useRealTimers();
  }
});

test("past midnight with signal, the new day is asked for without a touch", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-16T20:00:00Z") });
  try {
    const { fetchMock } = renderToday(wednesday);
    expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
    await vi.waitFor(async () => expect(await allPrepared(null)).toHaveLength(3));
    const asked = () => fetchMock.mock.calls.filter(([url]) => url === "/api/v1/today").length;
    const before = asked();
    vi.setSystemTime(Date.parse("2026-12-18T07:00:00Z"));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(asked()).toBe(before + 1));
    expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

// ---- The plan changed in another tab or on another device, a moment after this one prepared it

describe("back on Today after the plan was changed elsewhere", () => {
  const pull = exerciseItem("i-2", "face_pull", [repsSet("p3", 60)]);
  const both = prepared(
    [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)]), pull],
    [
      preparedItem("i-1", "bench_press", "Bench press"),
      preparedItem("i-2", "face_pull", "Face pull"),
    ],
  );
  const NEXT = "00000000-0000-4000-8000-0000000000ab";
  const without = structuredClone(benchOnly);
  without.session_template.plan_revision_id = NEXT;

  /**
   * Today with both exercises, prepared; `change()` removes the second one on the server, and
   * `prepares(false)` makes preparing fail.
   */
  async function opened(today = wednesday) {
    let changed = false;
    let working = true;
    const fetchMock = stubFetch({
      "GET /api/v1/today": () => json(today),
      "POST /api/v1/workouts/prepare": () =>
        working ? json(changed ? without : both) : json({ error: { code: "x" } }, 500),
      "GET /api/v1/progress/board": noFigures,
      [`GET /api/v1/plans/${PLAN_ID}`]: () =>
        json(changed ? { ...planOut, revision_id: NEXT } : planOut),
      [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
        json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-b", workout_name: "Day B" }),
    });
    const result = renderScreen(<TodayScreen />);
    result.queryClient.setQueryData(ME_KEY, fakeMe);
    expect(await screen.findByText("Face pull")).toBeVisible();
    await vi.waitFor(async () => expect(await allPrepared(null)).toHaveLength(3));
    await waitFor(() => expect(result.queryClient.isFetching()).toBe(0));
    const asked = (path: string) => fetchMock.mock.calls.filter(([url]) => url === path).length;
    const change = () => void (changed = true);
    return { ...result, asked, change, prepares: (works: boolean) => void (working = works) };
  }
  // It bubbles, as the browser's does: the query client listens on the window.
  const comeBack = () =>
    act(() => void document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));

  test("the list, every copy kept for the gym and Start have the plan as it is now", async () => {
    const user = userEvent.setup();
    const { change, router } = await opened();
    change();
    comeBack();

    await waitFor(() => expect(screen.queryByText("Face pull")).not.toBeInTheDocument());
    expect(screen.getByText("Bench press")).toBeVisible();
    await vi.waitFor(async () => {
      for (const id of ["w-a", "w-b", "w-c"]) {
        expect(await cachedPrepared(PLAN_ID, id)).toEqual(without);
      }
    });

    await user.click(screen.getByRole("button", { name: "Start workout" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
    const started = (await listWorkouts()).map(({ state }) => state.prepared);
    expect(started.map((p) => p.session_template.plan_revision_id)).toEqual([NEXT]);
  });

  test("copies that could not be prepared are tried again on the next return", async () => {
    const { asked, change, prepares, queryClient } = await opened();
    change();
    prepares(false);
    const before = asked("/api/v1/workouts/prepare");
    comeBack();
    await waitFor(() => expect(asked("/api/v1/workouts/prepare")).toBeGreaterThan(before));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(await cachedPrepared(PLAN_ID, "w-b")).toEqual(both);

    prepares(true);
    comeBack();
    await vi.waitFor(async () => {
      for (const id of ["w-a", "w-b", "w-c"]) {
        expect(await cachedPrepared(PLAN_ID, id)).toEqual(without);
      }
    });
  });

  test("the plan is as it was: nothing is prepared again", async () => {
    const { asked, queryClient } = await opened();
    const [prepares, todays] = [asked("/api/v1/workouts/prepare"), asked("/api/v1/today")];
    comeBack();
    await waitFor(() => expect(asked("/api/v1/today")).toBe(todays + 1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(asked("/api/v1/workouts/prepare")).toBe(prepares);
  });

  test("without signal the kept workout stays, and starts", async () => {
    const user = userEvent.setup();
    const { change, router, queryClient } = await opened();
    change();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    comeBack();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByText("Face pull")).toBeVisible();
    expect(await allPrepared(null)).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Start workout" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
  });

  test("a workout already started keeps what it started with", async () => {
    const created = createWorkout({
      owner: fakeMe.id,
      sessionId: SESSION_ID,
      planId: PLAN_ID,
      prepared: both,
    });
    const started = reduce(created, { type: "START" }, Date.now());
    await saveChange(null, started);
    const { change, asked } = await opened({ ...wednesday, active_session_id: SESSION_ID });
    const before = asked("/api/v1/workouts/prepare");
    change();
    comeBack();
    await waitFor(() => expect(asked("/api/v1/workouts/prepare")).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText("Face pull")).not.toBeInTheDocument());
    expect((await loadSession(SESSION_ID))!.prepared).toEqual(both);
  });
});

// ---- "2 workouts this week" from the last set to the server's next answer, on screen

describe("the count of the week never drops around a sync", () => {
  const rotationOf = (next: "w-b" | "w-c", done: string[], from: string, at: number): Today =>
    answer({
      workouts: [
        {
          workout_id: next,
          name: next === "w-b" ? "Day B" : "Day C",
          predicted_s: 3480,
          reason: "next_in_rotation",
        },
      ],
      week: [dayA("open"), dayB("open"), dayC].map((w) => ({ ...w, weekday: null, state: "open" })),
      done_this_week: done.length,
      done_sessions: done,
      rotated_from: { session_id: from, started_at: new Date(at).toISOString() },
    });

  test.each(["before", "after"])("the old answer arrives %s the fresh one", async (order) => {
    // Wednesday, so that "this week" holds both workouts whatever day the tests run.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-16T18:00:00Z") });
    const texts: string[] = [];
    try {
      const now = Date.now();
      const before = rotationOf("w-b", ["s-0"], "s-0", now - 24 * 3_600_000);
      const after = rotationOf("w-c", ["s-0", SESSION_ID], SESSION_ID, now);
      let todayAnswer: () => Response | Promise<Response> = () => json(before);
      const dayBOnly = structuredClone(benchOnly);
      dayBOnly.session_template.workout.id = "w-b";
      stubFetch({
        "GET /api/v1/today": () => todayAnswer(),
        "POST /api/v1/workouts/prepare": () => json(dayBOnly),
        "GET /api/v1/progress/board": noFigures,
        [`GET /api/v1/plans/${PLAN_ID}`]: () => json(planOut),
        [`GET /api/v1/sessions/${SESSION_ID}`]: () => json({ status: "finished" }),
        "GET /api/v1/auth/me": () => json(fakeMe),
        "POST /api/v1/sync": () => json(taken(SESSION_ID, "finished", "set-1")),
      });
      await rememberUser(fakeMe);
      const { queryClient } = renderScreen(<TodayScreen />);
      queryClient.setQueryData(ME_KEY, fakeMe);
      expect(await screen.findByText("1 workout this week")).toBeVisible();

      let state: WorkoutState = createWorkout({
        owner: fakeMe.id,
        sessionId: SESSION_ID,
        planId: PLAN_ID,
        prepared: dayBOnly,
      });
      state = reduce(state, { type: "START" }, now);
      state = reduce(state, { type: "SET_DONE", setId: "set-1" }, now + 60_000);
      const done = reduce(state, { type: "FINISH" }, now + 120_000);
      // An answer worked out before the sync is on its way from here on.
      const old = onItsWay(before);
      todayAnswer = old.answer;
      void queryClient.invalidateQueries({ queryKey: ["today"] });
      await act(() => saveChange(state, done));
      expect(await screen.findByText("2 workouts this week")).toBeVisible();

      const look = () => texts.push(`${document.querySelector("h1")?.textContent}: ${
        document.body.textContent?.match(/\d workouts? this week/)?.[0]
      }`);
      const observer = new MutationObserver(look);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      look();

      const fresh = onItsWay(after);
      todayAnswer = fresh.answer;
      await act(() => syncer.syncNow()); // accepted: Today is asked again
      await act(() => queryClient.invalidateQueries({ queryKey: ["local-workout"] }));
      const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 40)));
      await pause();
      for (const one of order === "before" ? [old, fresh] : [fresh, old]) {
        one.arrive();
        await pause();
        look();
      }
      observer.disconnect();
      expect(new Set(texts)).toEqual(new Set(["Day C: 2 workouts this week"]));

      // Opened again without signal, it still says so.
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
      await act(() => queryClient.resetQueries({ queryKey: ["today"] }));
      expect(await screen.findByText("2 workouts this week")).toBeVisible();
      expect(screen.getByRole("heading", { level: 1, name: "Day C" })).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });
});

test("a counted workout reopened on this phone is resumed, not called done", async () => {
  const workout = structuredClone(benchOnly);
  workout.session_template.workout.id = "w-b";
  workout.session_template.workout.name = "Day B";
  const now = Date.now();
  let state = createWorkout({ owner: fakeMe.id, sessionId: SESSION_ID, planId: PLAN_ID, prepared: workout });
  state = reduce(state, { type: "START" }, now);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, now + 60_000);
  const done = reduce(state, { type: "FINISH" }, now + 120_000);
  await saveChange(state, done);
  await serverHas(done); // the server has it, finished
  await saveChange(done, reduce(done, { type: "ADD_SET", setKey: "extra" }, now + 180_000));
  // The server has not heard of the reopening: it still counts the finished workout.
  renderToday(
    answer({
      week: [dayA("open"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 1,
      done_sessions: [SESSION_ID],
    }),
  );
  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.queryByText(/Day B done/)).not.toBeInTheDocument();
});

test("a workout finished on another device is done here, though a change still waits", async () => {
  const workout = structuredClone(benchOnly);
  workout.session_template.workout.id = "w-b";
  const now = Date.now();
  let state = createWorkout({ owner: fakeMe.id, sessionId: SESSION_ID, planId: PLAN_ID, prepared: workout });
  state = reduce(state, { type: "START" }, now);
  await saveChange(null, state);
  await serverHas(state);
  await saveChange(state, reduce(state, { type: "ADD_SET", setKey: "extra" }, now + 60_000));
  renderToday(
    answer({
      week: [dayA("open"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 1,
      done_sessions: [SESSION_ID],
    }),
  );
  expect(await screen.findByText(/Day B done/)).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Choose a workout" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
});

describe("what an agent changed", () => {
  const change = agentChange({ plan_id: PLAN_ID });
  const planned = (parts: Partial<Today> = {}) =>
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
      unseen_agent_changes: [change.revision_id],
      ...parts,
    });
  const UNSEEN = `/api/v1/plans/${PLAN_ID}/unseen-agent-changes`;
  const review = () => screen.findByRole("button", { name: "Claude changed Monday. Review" });
  const asked = (mock: ReturnType<typeof stubFetch>) =>
    mock.mock.calls.filter(([url]) => String(url).endsWith(UNSEEN)).length;

  function show(today: Today, unseen: () => Response = () => json([change]), wide = false) {
    if (wide)
      vi.stubGlobal("matchMedia", () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    const shown = renderToday(today);
    const rest = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === UNSEEN) return unseen();
      if (path.endsWith("/revisions/seen")) {
        today.unseen_agent_changes = []; // the answer to the next question about today
        return new Response(null, { status: 204 });
      }
      return rest(input, init);
    });
    return shown;
  }

  test("has one line, its review and Keep on the phone", async () => {
    const user = userEvent.setup();
    show(planned());
    await user.click(await review());
    expect(screen.getByRole("dialog", { name: "Claude changed Monday" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Keep" }));
    // The sheet closes at once; the line goes with the new data, a moment later.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: /Review$/ })).toBeNull();
    });
    expect(screen.getByRole("heading", { level: 1, name: "Day A" })).toHaveFocus();
  });

  test("is reviewed beside the week on a computer", async () => {
    const user = userEvent.setup();
    const { router } = show(planned(), undefined, true);
    await user.click(await review());
    await waitFor(() => expect(router.state.location.href).toBe(`/plan/${PLAN_ID}?review=true`));
  });

  test("is never there during a workout", async () => {
    const { fetchMock } = show(planned({ active_session_id: SESSION_ID }));
    await screen.findByRole("button", { name: "Resume" });
    await screen.findByText("Bench press");
    expect(screen.queryByRole("button", { name: /Review$/ })).toBeNull();
    expect(asked(fetchMock)).toBe(0);
  });

  test("is not there on a copy kept for when there is no signal", async () => {
    await cachePrepared(PLAN_ID, "w-a", benchOnly, await ask());
    await setMeta("today", { date: userDate(), today: planned() });
    renderOffline();
    // The list of changes would come, but Today itself is old.
    const none = vi.fn((url: string) =>
      url.endsWith(UNSEEN) ? Promise.resolve(json([change])) : Promise.reject(new TypeError("Failed to fetch")),
    );
    vi.stubGlobal("fetch", none);
    await screen.findByText("Offline, saved here");
    await act(() => new Promise((later) => setTimeout(later, 100)));
    expect(screen.queryByRole("button", { name: /Review$/ })).toBeNull();
    expect(none.mock.calls.filter(([url]) => url.endsWith(UNSEEN))).toEqual([]);
  });

  test("does not keep Today from working when it cannot be asked for", async () => {
    show(planned(), () => json({ error: { code: "internal", detail: null } }, 500));
    expect(await screen.findByRole("button", { name: "Start workout" })).toBeEnabled();
    expect(await screen.findByText("Bench press")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Review$/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("is there too when the agent left no workout in the plan", async () => {
    const user = userEvent.setup();
    show(planned({ workouts: [], week: [], next: null }));
    await user.click(await review());
    expect(screen.getByRole("dialog", { name: "Claude changed Monday" })).toBeVisible();
  });

  test("an open review stays with its plan when another one is followed meanwhile", async () => {
    const user = userEvent.setup();
    const today = planned();
    const { fetchMock, queryClient } = show(today);
    await user.click(await review());
    const other = "00000000-0000-4000-8000-0000000000c7";
    Object.assign(today, { plan_id: other, unseen_agent_changes: [] });
    await act(() => queryClient.refetchQueries({ queryKey: ["today"] }));
    await waitFor(() => expect(queryClient.getQueryData<Today>(["today"])?.plan_id).toBe(other));
    await user.click(screen.getByRole("button", { name: "Keep" }));
    const sent = () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith("/seen"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toContain(PLAN_ID);
  });

  test("nothing is asked for when there is none", async () => {
    const { fetchMock } = show(planned({ unseen_agent_changes: [] }));
    await screen.findByText("Bench press");
    expect(asked(fetchMock)).toBe(0);
  });
});
