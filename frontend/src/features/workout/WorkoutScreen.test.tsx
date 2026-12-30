// The workout route (spec §2.1, §4.1): full screen and dark with no navigation, the theme colour,
// Set done with its sound, logged once per tap, and a failed save. Invented data.
import { QueryClient } from "@tanstack/react-query";
import { createBrowserHistory, createMemoryHistory, type RouterHistory } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "../../App";
import { fetchMe, getQueryClient, ME_KEY, setQueryClient } from "../../api/client";
import { clearNotices, showNotice } from "../../lib/notices";
import { play } from "../../lib/sound/player";
import { createAppRouter } from "../../router";
import { userDeleted } from "../../test/deletes";
import { fakeMe, json, stubFetch } from "../../test/render";
import {
  benchWorkout,
  exerciseItem,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  substitute,
  supersetWorkout,
} from "../../test/workoutFixtures";
import { clearOfflineData, db } from "../../offline/db";
import { hear, inTurn, listWorkouts, loadSession, queueChanged } from "../../offline/queue";
import { syncer } from "../../offline/sync";
import { currentStep } from "./workoutMachine";
import { findResumable, loadWorkout, startWorkout } from "./workoutStore";

vi.mock("../../lib/sound/player", () => ({ play: vi.fn(), unlock: vi.fn() }));

/** From now on nothing can be written to these stores of this phone (storage full or blocked). */
function storageFails(...stores: string[]) {
  const put = IDBObjectStore.prototype.put;
  return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    if (stores.includes(this.name)) throw new DOMException("full", "QuotaExceededError");
    return put.apply(this, args);
  });
}

const SESSION = "00000000-0000-4000-8000-00000000c001";

const noPlan = () =>
  json({ plan_id: null, workouts: [], week: [], next: null, done_this_week: 0, done_sessions: [], rotated_from: null, active_session_id: null });

function themeColor() {
  return document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content;
}

async function openWorkout(
  workout = benchWorkout(),
  first = "Bench press",
  history: RouterHistory = createMemoryHistory({ initialEntries: [`/workout/${SESSION}`] }),
) {
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "GET /api/v1/today": noPlan,
    "POST /api/v1/sync": () => json({ accepted_ids: [], rejected: [], sessions: [] }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  await startWorkout(SESSION, "plan-1", workout);
  const router = createAppRouter(queryClient, history);
  const view = render(<App router={router} queryClient={queryClient} />);
  await screen.findByRole("heading", { level: 1, name: first });
  return { ...view, router };
}

beforeEach(() => {
  vi.mocked(play).mockClear();
  clearNotices();
});
afterEach(() => vi.restoreAllMocks());

test("the workout is full screen and dark, with no navigation around it", async () => {
  const { container } = await openWorkout();

  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Plan" })).not.toBeInTheDocument();
  expect(container.querySelector(".workout")).toHaveClass("dark");
});

test("opening sets the theme colour dark; leaving sets it back and the workout stays open", async () => {
  const user = userEvent.setup();
  const { router } = await openWorkout();
  expect(themeColor()).toBe("#111315");

  await user.click(screen.getByRole("link", { name: "Leave workout" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(screen.queryByRole("button", { name: "Set done" })).not.toBeInTheDocument();
  expect(themeColor()).toBe("#F6F6F7");
  expect(await findResumable()).toBe(SESSION);
});

test("Set done plays the set sound, and a second tap in the same render logs once", async () => {
  await openWorkout();
  const setDone = screen.getByRole("button", { name: "Set done" });

  // Both taps land before React draws the rest: the second must not log the next set.
  act(() => {
    setDone.click();
    setDone.click();
  });

  expect(play).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledWith("set");
  await waitFor(async () =>
    expect(Object.keys((await loadWorkout(SESSION)).sets)).toHaveLength(1),
  );
});

describe("finished on another device while it is open here", () => {
  const finishedThere = (...accepted_ids: string[]) =>
    stubFetch({
      "GET /api/v1/auth/me": () => json(fakeMe),
      "GET /api/v1/today": noPlan,
      "GET /api/v1/progress/board": noPlan,
      [`GET /api/v1/sessions/${SESSION}/summary`]: () => json({ error: { code: "no" } }, 500),
      "POST /api/v1/sync": () =>
        json({
          accepted_ids: [SESSION, ...accepted_ids],
          rejected: [],
          sessions: [{ id: SESSION, status: "finished", ended_at: new Date().toISOString() }],
        }),
    });

  test("the next set's sync shows Finish; adding a set there reopens it", async () => {
    const user = userEvent.setup();
    await openWorkout();
    await act(() => syncer.syncNow());
    finishedThere();
    await user.click(screen.getByRole("button", { name: "Set done" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Day A done" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Set done" })).not.toBeInTheDocument();
    expect(Object.keys((await loadWorkout(SESSION)).sets)).toHaveLength(1);

    await act(() => syncer.syncNow());
    stubFetch({}); // no signal: the server does not hear of the reopening
    await user.click(screen.getByRole("button", { name: "Fix a set" }));
    await user.click(await screen.findByRole("button", { name: "Add a set" }));
    expect(await screen.findByRole("button", { name: "Set done" })).toBeVisible();
    await inTurn(async () => undefined);
    expect((await listWorkouts()).map(({ is }) => is)).toEqual(["reopened"]);
  });

  test("with All sets open: a set added on Finish comes back to Lift, not to All sets", async () => {
    const user = userEvent.setup();
    await openWorkout();
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
    await screen.findByRole("button", { name: "Set done" });
    await act(() => syncer.syncNow());
    finishedThere();
    await user.click(screen.getByRole("button", { name: "One set more" }));
    await user.click(screen.getByRole("button", { name: "All sets" }));
    await act(() => syncer.syncNow()); // only the workout is sent, no set

    await screen.findByRole("heading", { level: 1, name: "Day A done" });
    stubFetch({});
    await user.click(screen.getByRole("button", { name: "Fix a set" }));
    await user.click(await screen.findByRole("button", { name: "Add a set" }));
    expect(await screen.findByRole("button", { name: "Set done" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("with Adjust today open: Finish shows, and the sheet is gone", async () => {
    const user = userEvent.setup();
    await openWorkout();
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
    await act(() => syncer.syncNow());
    finishedThere();
    await user.click(screen.getByRole("button", { name: "One set more" }));
    await user.click(screen.getByRole("button", { name: "All sets" }));
    await user.click(screen.getByRole("button", { name: "Adjust today" }));
    await act(() => syncer.syncNow());

    await screen.findByRole("heading", { level: 1, name: "Day A done" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a set logged while the phone looks it up stays on screen", async () => {
    const user = userEvent.setup();
    await openWorkout();
    await act(() => syncer.syncNow());
    stubFetch({});
    await act(() =>
      inTurn(async () => void (await hear(SESSION, { status: "finished", endedAt: Date.now() }))),
    );
    let go!: () => void;
    void inTurn(() => new Promise<void>((resolve) => (go = resolve)));
    act(() => queueChanged()); // it looks, once its turn comes
    await user.click(screen.getByRole("button", { name: "Set done" }));
    go();

    await screen.findByRole("heading", { level: 1, name: "Day A done" });
    expect(screen.getByText(/\b1 set\b(?! so far)/)).toBeVisible();
  });

  test("a set this phone could not store stays on screen until it is stored", async () => {
    const user = userEvent.setup();
    await openWorkout();
    await act(() => syncer.syncNow());
    storageFails("sets");
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await screen.findByRole("heading", { level: 1, name: "Rest" });
    await waitFor(() => expect(syncer.status().unsaved).toBe(true));
    await act(() =>
      inTurn(async () => void (await hear(SESSION, { status: "finished", endedAt: Date.now() }))),
    );
    await act(() => inTurn(async () => undefined));
    expect(screen.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  });
});

test.each([
  ["nobody is signed in any more", null, "/sign-in"],
  ["someone else is signed in", { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" }, "/"],
])("%s: the open workout leaves the screen", async (_, me, path) => {
  const { router } = await openWorkout();
  stubFetch({
    "GET /api/v1/auth/me": () => (me ? json(me) : json({ error: { code: "no" } }, 401)),
    "GET /api/v1/auth/providers": () => json({ google: false, demo: false }),
    "GET /api/v1/today": noPlan,
    "GET /api/v1/progress/board": noPlan,
  });
  await act(() => syncer.syncNow()); // what opening it asked has been answered
  act(() => getQueryClient().setQueryData(ME_KEY, me)); // say, asked as the tab got the focus

  await waitFor(() => expect(router.state.location.pathname).toBe(path));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Set done" })).not.toBeInTheDocument(),
  );
});

test("someone else is found to be signed in: the open workout leaves the screen", async () => {
  const { router } = await openWorkout();
  await act(() => syncer.syncNow());
  await act(() => fetchMe());
  stubFetch({
    "GET /api/v1/auth/me": () => json({ ...fakeMe, id: "00000000-0000-4000-8000-000000000002" }),
    "GET /api/v1/today": noPlan,
    "GET /api/v1/progress/board": noPlan,
  });
  await act(() => fetchMe());
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
});

const SIGNED_OUT = () => json({ error: { code: "no" } }, 401);

test("signed out in another tab: the next tap finds out, and the workout leaves the screen", async () => {
  const { router } = await openWorkout();
  stubFetch({
    "GET /api/v1/auth/me": SIGNED_OUT,
    "GET /api/v1/auth/providers": () => json({ google: false, demo: false }),
  });
  await clearOfflineData();
  fireEvent.click(screen.getByRole("button", { name: "Set done" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
});

describe("someone signs in on the page someone else used", () => {
  const demo = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002", is_demo: true };
  const never = () => new Promise<Response>(() => {});

  /** Today, seen by A with a workout to resume; from then on Today gets no answer. */
  async function todayOfA() {
    const { router } = await openWorkout();
    stubFetch({
      "GET /api/v1/auth/me": () => json(fakeMe),
      "GET /api/v1/today": async () => json({ ...(await noPlan().json()), active_session_id: SESSION }),
      "GET /api/v1/progress/board": never,
      [`GET /api/v1/sessions/${SESSION}`]: () => json({ status: "active" }),
    });
    await act(() => router.navigate({ to: "/" }));
    await screen.findByRole("button", { name: "Resume" });
    getQueryClient().setQueryData(["progress", "trained"], ["of A"]);
    stubFetch({
      "GET /api/v1/auth/me": SIGNED_OUT,
      "GET /api/v1/auth/providers": () => json({ google: false, demo: true }),
      "POST /api/v1/demo": () => json(demo),
      "POST /api/v1/sync": () => json({ accepted_ids: [], rejected: [], sessions: [] }),
      "GET /api/v1/today": never,
      "GET /api/v1/progress/board": never,
      [`GET /api/v1/sessions/${SESSION}`]: SIGNED_OUT,
    });
    return router;
  }

  test("the demo is shown nothing of theirs", async () => {
    const router = await todayOfA();
    await clearOfflineData(); // signed out in another tab
    act(() => getQueryClient().setQueryData(ME_KEY, null));
    await act(() => router.navigate({ to: "/sign-in" }));
    await userEvent.click(await screen.findByRole("button", { name: /demo/i }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await screen.findAllByRole("navigation");
    expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
    expect(getQueryClient().getQueryData(["progress", "trained"])).toBeUndefined();
  });

  test("this tab learns of it on Today: what it showed goes", async () => {
    await todayOfA();
    await clearOfflineData();
    stubFetch({
      "GET /api/v1/auth/me": () => json(demo),
      "GET /api/v1/today": never,
      "GET /api/v1/progress/board": never,
    });
    await act(() => fetchMe());

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument(),
    );
  });

  test("the same person again: Today stays as it is", async () => {
    await todayOfA();
    stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
    act(() => getQueryClient().setQueryData(ME_KEY, null));
    await act(() => fetchMe());

    expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
    expect(getQueryClient().getQueryData(["progress", "trained"])).toEqual(["of A"]);
  });
});

test("Enter on the desktop is Set done", async () => {
  await openWorkout();

  fireEvent.keyDown(document.body, { key: "Enter" });

  expect(play).toHaveBeenCalledWith("set");
  expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();
});

test("All sets opens the sets of the exercise, and the keys rest while it is open", async () => {
  const user = userEvent.setup();
  await openWorkout();

  await user.click(screen.getByRole("button", { name: "All sets" }));
  const sheet = screen.getByRole("dialog", { name: "All sets" });
  expect(within(sheet).getByRole("list", { name: "Sets of Bench press" })).toBeVisible();
  expect(sheet).toHaveClass("modal--sheet");

  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(play).not.toHaveBeenCalled();
});

test("at 1440 All sets is a panel on the right", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const user = userEvent.setup();
  await openWorkout();

  await user.click(screen.getByRole("button", { name: "All sets" }));
  expect(screen.getByRole("dialog", { name: "All sets" })).toHaveClass("modal--side");
});

test("a set removed in All sets can be undone from its toast, inside the sheet", async () => {
  const user = userEvent.setup();
  await openWorkout();
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  await user.click(await screen.findByRole("button", { name: "All sets" }));
  const sheet = screen.getByRole("dialog", { name: "All sets" });

  await user.click(within(sheet).getByRole("button", { name: /52.5 × 8/ }));
  await user.click(within(sheet).getByRole("button", { name: "Remove set" }));

  // The toast sits in the sheet, so Tab reaches Undo while the sheet holds the focus.
  const undo = within(sheet).getByRole("button", { name: "Undo" });
  expect(screen.getByText("Set 1 of 3")).toBeInTheDocument();
  await user.click(undo);
  expect(await screen.findByText("Set 2 of 3")).toBeInTheDocument();
  await waitFor(async () => expect(Object.values((await loadWorkout(SESSION)).sets)[0]!.removed).toBe(false));
});

test("in a superset Swap changes only the exercise on screen", async () => {
  const workout = supersetWorkout(2);
  workout.items[0]!.substitutes = [substitute("band_pull_apart", "Band pull-apart")];
  workout.items[1]!.substitutes = [
    substitute("cable_raise", "Cable lateral raise", "Even pull all the way"),
  ];
  const user = userEvent.setup();
  await openWorkout(workout, "Face pull");
  // Face pull done; no rest inside a round: lateral raise is on screen.
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await screen.findByRole("heading", { level: 1, name: "Lateral raise" });

  await user.click(screen.getByRole("button", { name: "All sets" }));
  const change = screen.getByRole("group", { name: "Change Lateral raise" });
  await user.click(within(change).getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  expect(within(swap).getByRole("heading", { name: "Instead of Lateral raise" })).toBeVisible();
  expect(within(swap).queryByText("Band pull-apart")).not.toBeInTheDocument();
  await user.click(within(swap).getByRole("button", { name: /Cable lateral raise/ }));
  await user.click(within(swap).getByRole("button", { name: "Swap" }));

  expect(
    await screen.findByRole("heading", { level: 1, name: "Cable lateral raise" }),
  ).toBeVisible();
  await waitFor(async () =>
    expect((await loadWorkout(SESSION)).blocks[0]!.members.map((m) => m.slug)).toEqual([
      "face_pull",
      "cable_raise",
    ]),
  );
});

/** Bench press (3 sets), then a curl (2 sets). */
function benchThenCurl() {
  const workout = benchWorkout();
  workout.session_template.workout.sections![0]!.items!.push(
    exerciseItem("i-curl", "curl", [repsSet("c1", 60), repsSet("c2", 60)]),
  );
  workout.items.push(preparedItem("i-curl", "curl", "Curl"));
  return workout;
}

const skipOnScreen = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Skip exercise" }));
};
const skippedOf = async () =>
  (await loadWorkout(SESSION)).blocks.flatMap((b) => b.members.map((m) => m.skipped));

test("Skip closes All sets, shows the next exercise and can be undone", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await skipOnScreen(user);

  // The button that was tapped is gone: the focus goes to what comes next.
  expect(await screen.findByRole("heading", { level: 1, name: "Curl" })).toHaveFocus();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("Skipped Bench press")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  const bench = await screen.findByRole("heading", { level: 1, name: "Bench press" });
  expect(bench).toHaveFocus(); // Undo, which had the focus, is gone
  expect(screen.queryByText("Skipped Bench press")).not.toBeInTheDocument();
  await waitFor(async () => expect(await skippedOf()).toEqual([null, null]));
});

test("Skip in a superset names and skips only the exercise on screen", async () => {
  const user = userEvent.setup();
  await openWorkout(supersetWorkout(), "Face pull");
  await skipOnScreen(user);

  expect(await screen.findByRole("heading", { level: 1, name: "Lateral raise" })).toBeVisible();
  expect(screen.getByText("Skipped Face pull")).toBeVisible();
  await waitFor(async () => expect(await skippedOf()).toEqual(["user", null]));
});

test("skipping the rest of a round rests; Undo there goes back to the exercise", async () => {
  const user = userEvent.setup();
  await openWorkout(supersetWorkout(), "Face pull");
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await screen.findByRole("heading", { level: 1, name: "Lateral raise" });
  await skipOnScreen(user);

  expect(await screen.findByRole("heading", { level: 1, name: "Rest" })).toHaveFocus();
  expect(screen.getByText(/^Then /)).toBeVisible();
  expect(screen.getByText("Skipped Lateral raise")).toBeVisible();
  expect(screen.queryByRole("button", { name: /One more/ })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Lateral raise" })).toHaveFocus();
  await waitFor(async () => expect(await skippedOf()).toEqual([null, null]));
  const { phase, sets } = await loadWorkout(SESSION);
  expect([phase, Object.values(sets).map((s) => s.restTakenS)]).toEqual(["lift", [null]]);
});

test("two taps on Skip before the next render skip one exercise", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await user.click(screen.getByRole("button", { name: "All sets" }));
  const skip = screen.getByRole("button", { name: "Skip exercise" });
  act(() => {
    skip.click();
    skip.click();
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Curl" })).toBeVisible();
  await waitFor(async () => expect(await skippedOf()).toEqual(["user", null]));
});

test("skipping the last exercise shows the toast on Finish, and Undo goes back to it", async () => {
  const user = userEvent.setup();
  await openWorkout();
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  await skipOnScreen(user);

  expect(await screen.findByRole("heading", { level: 1, name: "Day A done" })).toHaveFocus();
  expect(screen.getByText("Skipped Bench press")).toBeVisible();
  expect(screen.queryByText("Save these changes to your plan?")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Set 2 of 3")).toBeVisible();
  await waitFor(async () =>
    expect(await loadWorkout(SESSION)).toMatchObject({ status: "active", phase: "lift" }),
  );
  expect(Object.keys((await loadWorkout(SESSION)).sets)).toHaveLength(1);
});

const setMore = () => screen.getByRole("button", { name: "One set more" });
const setFewer = () => screen.getByRole("button", { name: "One set fewer" });
const plannedSets = async () =>
  (await loadWorkout(SESSION)).blocks.map((b) => b.members[0]!.sets.length);

test("− Set and + Set change the count, with no toast while sets are left", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());

  await user.click(setMore());
  expect(await screen.findByText("Set 1 of 4")).toBeVisible();
  await user.click(setFewer());
  await user.click(setFewer());
  expect(await screen.findByText("Set 1 of 2")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  await waitFor(async () => expect(await plannedSets()).toEqual([2, 2]));
});

test("removing the last set left says 'Removed a set' with Undo", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  for (let i = 0; i < 2; i++) {
    await user.click(await screen.findByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  }
  expect(await screen.findByText("Set 3 of 3")).toBeVisible();
  await user.click(setFewer());

  expect(await screen.findByRole("heading", { level: 1, name: "Curl" })).toBeVisible();
  expect(screen.getByText("Removed a set")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Bench press" })).toHaveFocus();
  expect(screen.getByText("Set 3 of 3")).toBeVisible();
  await waitFor(async () => expect(await plannedSets()).toEqual([3, 2]));
});

test("removing the last set of the workout says so on Finish; Undo goes back to it", async () => {
  const user = userEvent.setup();
  await openWorkout();
  for (let i = 0; i < 2; i++) {
    await user.click(await screen.findByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  }
  await user.click(await screen.findByRole("button", { name: "One set fewer" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Day A done" })).toHaveFocus();
  expect(screen.getByText("Removed a set")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Set 3 of 3")).toBeVisible();
  await waitFor(async () => expect((await loadWorkout(SESSION)).status).toBe("active"));
  expect(Object.keys((await loadWorkout(SESSION)).sets)).toHaveLength(2);
});

test("two taps on − Set or + Set before the next render count once", async () => {
  await openWorkout(benchThenCurl());
  const twice = (button: HTMLElement) =>
    act(() => {
      button.click();
      button.click();
    });
  twice(setMore());
  expect(await screen.findByText("Set 1 of 4")).toBeVisible();
  twice(setFewer());
  expect(await screen.findByText("Set 1 of 3")).toBeVisible();
  await waitFor(async () => expect(await plannedSets()).toEqual([3, 2]));
});

test("− Set on a single set skips the exercise and says so, once", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await user.click(setFewer());
  await user.click(setFewer());
  expect(await screen.findByText("Set 1 of 1")).toBeVisible();
  const button = setFewer();
  act(() => {
    button.click();
    button.click();
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Curl" })).toBeVisible();
  expect(screen.getByText("Skipped Bench press")).toBeVisible();
  await waitFor(async () => expect(await skippedOf()).toEqual(["user", null]));
  expect(await plannedSets()).toEqual([1, 2]);
});

test("skipping the only exercise with nothing logged goes to 'Nothing logged yet'", async () => {
  const user = userEvent.setup();
  await openWorkout();
  await skipOnScreen(user);
  expect(await screen.findByRole("heading", { level: 1, name: "Nothing logged yet" })).toHaveFocus();
});

test("Bring back takes the Undo of that skip away", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await skipOnScreen(user);
  await user.click(screen.getByRole("button", { name: "All sets" }));
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Bring back/ }));
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  await waitFor(async () => expect(await skippedOf()).toEqual([null, null]));
});

test("Bring back leaves the Undo of something else", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await skipOnScreen(user);
  act(() => showNotice({ message: "Set removed", actionLabel: "Undo", onAction: () => {} }));
  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: /^Bring back/ }));
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
});

/** Take the logged set in this row out again, in All sets. */
async function takeOut(user: ReturnType<typeof userEvent.setup>, row: number) {
  await user.click(screen.getByRole("button", { name: "All sets" }));
  const sheet = screen.getByRole("dialog", { name: "All sets" });
  await user.click(within(sheet).getAllByRole("button", { name: /52.5 × 8/ })[row]!);
  await user.click(screen.getByRole("button", { name: "Remove set" }));
  await user.click(screen.getByRole("button", { name: "Close" }));
}

/** Sets 1 and 2 of 3 logged, then both taken out again: the Undo that shows is for set 2. */
async function takenOutTwice(user: ReturnType<typeof userEvent.setup>) {
  await openWorkout();
  for (let i = 0; i < 2; i++) {
    await user.click(await screen.findByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  }
  await takeOut(user, 0);
  await takeOut(user, 0);
}

test("− Set takes away the Undo of a logged set when its place goes, not before", async () => {
  const user = userEvent.setup();
  await takenOutTwice(user);
  await user.click(setFewer()); // the place of set 3
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await user.click(setFewer()); // of set 2
  expect(await screen.findByText("Set 1 of 1")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("− Set leaves the Undo of something else", async () => {
  const user = userEvent.setup();
  await takenOutTwice(user);
  await user.click(setFewer());
  act(() => showNotice({ message: "Other", actionLabel: "Undo", onAction: () => {} }));
  await user.click(setFewer()); // the place of set 2, which was logged and taken out before
  expect(await screen.findByText("Set 1 of 1")).toBeVisible();
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("one more set from Rest is what comes next, on the exercise just done", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  for (let i = 0; i < 3; i++) {
    await user.click(await screen.findByRole("button", { name: "Set done" }));
    if (i < 2) await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  }
  await user.click(await screen.findByRole("button", { name: "One more set" }));
  await user.click(screen.getByRole("button", { name: "Skip rest" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Bench press" })).toBeVisible();
  expect(screen.getByText("Set 4 of 4")).toBeVisible();
});

test("an Undo still showing from an earlier visit is gone when the workout opens again", async () => {
  const user = userEvent.setup();
  const { router } = await openWorkout(benchThenCurl());
  await skipOnScreen(user);
  await act(() => router.navigate({ to: "/" }));
  await screen.findByText("Skipped Bench press"); // Today shows it for its last seconds
  await act(() => router.navigate({ to: "/workout/$sessionId", params: { sessionId: SESSION } }));

  // Its Undo would act on the workout as it was before leaving, not on this one.
  await screen.findByRole("heading", { level: 1, name: "Curl" });
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("Cancel in Swap goes back to the workout, not to All sets", async () => {
  const user = userEvent.setup();
  await openWorkout();

  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  expect(screen.queryByRole("dialog", { name: "All sets" })).not.toBeInTheDocument();

  await user.click(within(swap).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Bench press" })).toBeVisible();
});

test("an Undo from before is gone once Swap opens: the swap is of the exercise it names", async () => {
  const user = userEvent.setup();
  await openWorkout(benchThenCurl());
  await skipOnScreen(user); // Undo would go back to the bench press, under the open sheet
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  expect(screen.getByRole("heading", { name: "Instead of Curl" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("with only the other side of the last set to do, there is no set to swap", async () => {
  const workout = prepared(
    [exerciseItem("i-a", "curl", [repsSet("c1", 60, { side: "each" })])],
    [preparedItem("i-a", "curl", "Curl")],
  );
  const user = userEvent.setup();
  await openWorkout(workout, "Curl");
  await user.click(screen.getByRole("button", { name: "All sets" }));
  expect(screen.getByRole("button", { name: "Swap exercise" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await user.click(await screen.findByRole("button", { name: "All sets" }));
  expect(screen.getByRole("button", { name: "Swap exercise" })).toBeDisabled();
});

test("the check's weight is the one Lift then shows, also from the third set on", async () => {
  const user = userEvent.setup();
  await openWorkout();
  const sets = ["40.000", "50.000", "60.000"].map((kg, set_index) => ({
    set_index, side: null, kg, reps: 10, duration_s: null, distance_m: null, pain: null,
  }));
  const done = { last: { date: "2026-12-01", sets } } as never;
  const exercises = [listedExercise("machine_press", "Machine press", { done })];
  stubFetch({ "GET /api/v1/workouts/exercises": () => json({ exercises, stacks: [] }) });
  for (let i = 0; i < 2; i++) {
    await user.click(await screen.findByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  }
  await user.click(await screen.findByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  await user.type(within(swap).getByRole("searchbox"), "machine");
  await user.click(await within(swap).findByRole("button", { name: /^Machine press/ }));
  expect(within(swap).getByRole("textbox", { name: /Weight/ })).toHaveValue("60");
  await user.click(within(swap).getByRole("button", { name: "Swap" }));
  await screen.findByRole("heading", { level: 1, name: "Machine press" });
  await waitFor(async () =>
    expect(currentStep(await loadWorkout(SESSION))).toMatchObject({
      slug: "machine_press",
      values: { kg: "60.000" },
    }),
  );
});

test("after a swap Lift shows the new exercise and its first side", async () => {
  const workout = benchWorkout();
  workout.items[0]!.substitutes = [
    { ...substitute("one_arm_press", "One-arm press"), is_unilateral: true },
  ];
  const user = userEvent.setup();
  await openWorkout(workout);

  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  await user.click(within(swap).getByRole("button", { name: /One-arm press/ }));
  expect(within(swap).getByRole("switch", { name: /Each side/ })).toBeChecked();
  await user.click(within(swap).getByRole("button", { name: "Swap" }));

  const title = await screen.findByRole("heading", { level: 1, name: "One-arm press" });
  await waitFor(() => expect(title).toHaveFocus());
  expect(screen.getByText(/right/i)).toBeVisible();
});

describe("Adjust today during the workout", () => {
  const openAdjust = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "All sets" }));
    await user.click(screen.getByRole("button", { name: "Adjust today" }));
    return screen.getByRole("dialog", { name: "Adjust today" });
  };

  test("is above Finish workout now in All sets; Done shows the next exercise", async () => {
    const user = userEvent.setup();
    await openWorkout(benchThenCurl());
    await user.click(screen.getByRole("button", { name: "All sets" }));
    const adjust = screen.getByRole("button", { name: "Adjust today" });
    const finish = screen.getByRole("button", { name: "Finish workout now" });
    expect(adjust.compareDocumentPosition(finish)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await user.click(adjust);
    const sheet = screen.getByRole("dialog", { name: "Adjust today" });
    await user.click(within(sheet).getByRole("switch", { name: "Bench press" }));
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    const title = await screen.findByRole("heading", { level: 1, name: "Curl" });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("an Undo from before is gone once the sheet opens: it would change what the sheet shows", async () => {
    const user = userEvent.setup();
    await openWorkout(benchThenCurl());
    await skipOnScreen(user);
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
    await openAdjust(user);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  test("Cancel changes nothing and goes back to the workout", async () => {
    const user = userEvent.setup();
    await openWorkout(benchThenCurl());
    const sheet = await openAdjust(user);
    await user.click(within(sheet).getByRole("switch", { name: "Bench press" }));
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Bench press" })).toBeVisible();
  });
});

test("a failed save shows its message and keeps the figures", async () => {
  const user = userEvent.setup();
  await openWorkout();
  storageFails("sessions");

  await user.click(screen.getByRole("button", { name: "More weight" }));

  expect(await screen.findByText("Could not save on this phone")).toBeVisible();
  expect(screen.getByLabelText("weight")).toHaveValue("55");
});

test("a set that could not be saved says so during its rest", async () => {
  const user = userEvent.setup();
  await openWorkout();
  storageFails("sets");

  await user.click(screen.getByRole("button", { name: "Set done" }));

  expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();
  expect(await screen.findByText("Could not save on this phone")).toBeVisible();
});

test("a workout that could not be saved as it finished says so on Finish", async () => {
  const user = userEvent.setup();
  await openWorkout();
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await user.click(await screen.findByRole("button", { name: "Skip rest" }));
  await user.click(await screen.findByRole("button", { name: "All sets" }));
  storageFails("sessions");
  await user.click(screen.getByRole("button", { name: "Skip exercise" }));

  expect(await screen.findByRole("button", { name: "Done" })).toBeVisible();
  expect(await screen.findByText("Could not save on this phone")).toBeVisible();
});

test("a workout deleted in another tab while it is open here says its sets are not saved", async () => {
  const user = userEvent.setup();
  await openWorkout();
  await inTurn(() => userDeleted(SESSION)); // the other tab: the same storage

  await user.click(screen.getByRole("button", { name: "Set done" }));

  expect(await screen.findByText("Could not save on this phone")).toBeVisible();
});

describe("leaving with changes this phone could not store", () => {
  const setsStored = async () => (await (await db()).getAllKeys("sets")).length;
  const allSavesEnded = () => act(() => inTurn(async () => undefined));
  const NOT_SAVED = "Could not save on this phone";
  /** On Today, which says that something is not saved, without a question on the way. */
  const onTodayUnsaved = async (router: { state: { location: { pathname: string } } }) => {
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Use the sample plan" })).toBeVisible();
    expect(await screen.findByText(NOT_SAVED)).toBeVisible();
  };
  const openAgain = (router: Awaited<ReturnType<typeof openWorkout>>["router"]) =>
    act(() => router.navigate({ to: "/workout/$sessionId", params: { sessionId: SESSION } }));

  let free = () => {};
  afterEach(() => free()); // a failed test does not hold up the next one
  /** This phone's storage is busy with something else until `go`. */
  function storageBusy() {
    const busy = new Promise<void>((resolve) => (free = resolve));
    void inTurn(() => busy);
    return () => act(async () => free());
  }

  test("Leave: Today says it is not saved, and Resume goes on with the set done", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    const full = storageFails("sessions", "sets");
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await screen.findByText(NOT_SAVED);

    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await onTodayUnsaved(router);

    full.mockRestore();
    await user.click(await screen.findByRole("button", { name: "Resume" }));
    expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();
    await waitFor(async () => expect(await setsStored()).toBe(1));
    await waitFor(() => expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument());
  });

  test("Done: the workout opens as finished again, and is stored then", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    const full = storageFails("sessions", "sets");
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
    await user.click(await screen.findByRole("button", { name: "All sets" }));
    await user.click(screen.getByRole("button", { name: "Skip exercise" }));
    await screen.findByText(NOT_SAVED);

    await user.click(screen.getByRole("button", { name: "Done" }));
    await onTodayUnsaved(router);

    full.mockRestore();
    await openAgain(router);
    expect(await screen.findByRole("button", { name: "Done" })).toBeVisible();
    await waitFor(async () => expect((await loadSession(SESSION))?.status).toBe("finished"));
    expect(await setsStored()).toBe(1);
  });

  test("Back, then Forward: no reload, and the set is still done", async () => {
    // Today, then the workout, numbered as the router numbers the pages it opens.
    window.history.replaceState({ __TSR_index: 0, __TSR_key: "today" }, "", "/");
    window.history.pushState({ __TSR_index: 1, __TSR_key: "workout" }, "", `/workout/${SESSION}`);
    const { router } = await openWorkout(benchWorkout(), "Bench press", createBrowserHistory());
    const full = storageFails("sessions", "sets");
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await screen.findByText(NOT_SAVED);
    const reload = vi.spyOn(window.history, "go");

    window.history.back();
    await onTodayUnsaved(router);
    window.history.forward();

    expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();
    expect(window.location.pathname).toBe(`/workout/${SESSION}`);
    expect(reload).not.toHaveBeenCalled(); // the router's own way to undo a step: go(0) reloads
    full.mockRestore();
    await act(() => router.navigate({ to: "/" }));
    await openAgain(router);
    await waitFor(async () => expect(await setsStored()).toBe(1));
    // Opening it saves it too: not on the phone of the next test.
    await screen.findByRole("heading", { name: "Rest" });
    await allSavesEnded();
    router.history.destroy();
  });

  test("a set done just after the tap on Leave, on slow storage that then fails, is not lost", async () => {
    const { router } = await openWorkout();
    await allSavesEnded();
    const go = storageBusy();
    fireEvent.click(screen.getByRole("link", { name: "Leave workout" }));
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    const full = storageFails("sessions", "sets");
    await go();
    await onTodayUnsaved(router);

    full.mockRestore();
    await openAgain(router);
    expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();
    await waitFor(async () => expect(await setsStored()).toBe(1));
  });

  test("a failed change, Leave, then a set that is saved: it stays done", async () => {
    const { router } = await openWorkout();
    await allSavesEnded();
    const go = storageBusy();
    fireEvent.click(screen.getByRole("button", { name: "More weight" }));
    fireEvent.click(screen.getByRole("link", { name: "Leave workout" }));
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError"); // the weight; the set is stored
    });
    await go();
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    for (let i = 0; i < 5; i++) await allSavesEnded(); // also those asked for by the ones before

    expect(put.mock.results[0]?.type).toBe("throw");
    const stored = (await loadSession(SESSION))!;
    expect(stored.phase).toBe("rest");
    expect(Object.keys(stored.sets)).toEqual([stored.lastSetId]);
    expect(syncer.status().unsaved).toBe(false);
  });

  test("opened again while the save still waits: it shows the set done, and keeps it", async () => {
    const { router } = await openWorkout();
    await allSavesEnded();
    const go = storageBusy();
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    fireEvent.click(screen.getByRole("link", { name: "Leave workout" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await openAgain(router);
    expect(await screen.findByRole("heading", { name: "Rest" })).toBeVisible();

    await go();
    await allSavesEnded();
    const stored = (await loadSession(SESSION))!;
    expect([stored.phase, Object.keys(stored.sets).length]).toEqual(["rest", 1]);
  });

  test("deleted in another tab: it can be left, and nothing asks for it afterwards", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    await inTurn(() => userDeleted(SESSION));
    await user.click(screen.getByRole("button", { name: "Set done" }));
    expect(await screen.findByText(NOT_SAVED)).toBeVisible();

    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    expect(await screen.findByRole("button", { name: "Use the sample plan" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
  });
});

/** The phone shows the page again `ms` after now (it slept, or the page was in the back). */
function wakeAfter(ms: number) {
  const at = Date.now() + ms;
  vi.spyOn(Date, "now").mockReturnValue(at);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

describe("Rest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("the clock is announced at the start and at 10 s, not each second", async () => {
    await openWorkout();
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await screen.findByRole("heading", { name: "Rest" });
    expect(screen.getByText("1:30 of rest left")).toBeInTheDocument();

    wakeAfter(35_000);
    expect(screen.getByText("0:55")).toBeInTheDocument();
    expect(screen.getByText("1:30 of rest left")).toBeInTheDocument();

    wakeAfter(46_000);
    expect(screen.getByText("0:09")).toBeInTheDocument();
    expect(screen.getByText("0:10 of rest left")).toBeInTheDocument();
    await waitFor(async () => expect((await loadWorkout(SESSION)).phase).toBe("rest"));
  });

  test("after a wake past the end of the rest, the next lift shows", async () => {
    await openWorkout();
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await screen.findByRole("heading", { name: "Rest" });

    wakeAfter(200_000);

    expect(await screen.findByRole("heading", { level: 1, name: "Bench press" })).toBeVisible();
    expect(screen.getByText("Set 2 of 3")).toBeVisible();
    expect(screen.getByText("Rest over")).toBeInTheDocument();
    // The rest's end is saved before the next test empties the device.
    await waitFor(async () => expect((await loadWorkout(SESSION)).phase).toBe("lift"));
  });
});

test("with nothing logged and nothing left, the leave button is still there", async () => {
  const user = userEvent.setup();
  await openWorkout();

  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Skip exercise" }));

  expect(await screen.findByRole("heading", { name: "Nothing logged yet" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Leave workout" })).toBeVisible();
});

describe("the workout route needs a signed-in user who accepted the terms", () => {
  function openAt(path: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    setQueryClient(queryClient);
    const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
    render(<App router={router} queryClient={queryClient} />);
    return router;
  }

  test("signed out goes to sign-in", async () => {
    stubFetch({
      "GET /api/v1/auth/me": () =>
        json({ error: { code: "unauthenticated", detail: null } }, 401),
      "GET /api/v1/auth/providers": () => json({ google: false, demo: true }),
    });
    const router = openAt(`/workout/${SESSION}`);

    await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  });

  test("terms not accepted goes to onboarding", async () => {
    stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, needs_terms: true }) });
    const router = openAt(`/workout/${SESSION}`);

    await waitFor(() => expect(router.state.location.pathname).toBe("/onboarding"));
  });
});
