// The workout route (spec §2.1, §4.1): full screen and dark with no navigation, the theme colour,
// Set done with its sound, logged once per tap, and a failed save. Invented data.
import { QueryClient } from "@tanstack/react-query";
import { createBrowserHistory, createMemoryHistory, type RouterHistory } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "../../App";
import { setQueryClient } from "../../api/client";
import { play } from "../../lib/sound/player";
import { createAppRouter } from "../../router";
import { fakeMe, json, stubFetch } from "../../test/render";
import { benchWorkout, prepared, preparedItem, substitute } from "../../test/workoutFixtures";
import { db } from "../../offline/db";
import { forgetSession, inTurn } from "../../offline/queue";
import { syncer } from "../../offline/sync";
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
    "POST /api/v1/sync": () => json({ accepted_ids: [], rejected: [] }),
  });
  await startWorkout(SESSION, "plan-1", workout);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  const router = createAppRouter(queryClient, history);
  const view = render(<App router={router} queryClient={queryClient} />);
  await screen.findByRole("heading", { level: 1, name: first });
  return { ...view, router };
}

beforeEach(() => {
  vi.mocked(play).mockClear();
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

test("in a superset the changes name both, and Swap changes only the exercise on screen", async () => {
  const member = (id: string, exercise: string) => ({
    id,
    exercise,
    cues: "",
    side: null,
    target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg: "20.000",
  });
  const superset = prepared(
    [
      {
        type: "group",
        id: "g-1",
        kind: "superset",
        rounds: 2,
        rest_after_round_s: 60,
        members: [member("m-a", "face_pull"), member("m-b", "lateral_raise")],
      },
    ],
    [
      preparedItem("m-a", "face_pull", "Face pull", {
        group_id: "g-1",
        substitutes: [substitute("band_pull_apart", "Band pull-apart")],
      }),
      preparedItem("m-b", "lateral_raise", "Lateral raise", {
        group_id: "g-1",
        substitutes: [substitute("cable_raise", "Cable lateral raise", "Even pull all the way")],
      }),
    ],
  );
  const user = userEvent.setup();
  await openWorkout(superset, "Face pull");
  // Face pull done; no rest inside a round: lateral raise is on screen.
  await user.click(screen.getByRole("button", { name: "Set done" }));
  await screen.findByRole("heading", { level: 1, name: "Lateral raise" });

  await user.click(screen.getByRole("button", { name: "All sets" }));
  const change = screen.getByRole("group", { name: "Change Face pull + Lateral raise" });
  await user.click(within(change).getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  expect(within(swap).getByRole("heading", { name: "Instead of Lateral raise" })).toBeVisible();
  expect(within(swap).queryByText("Band pull-apart")).not.toBeInTheDocument();
  await user.click(within(swap).getByRole("button", { name: /Cable lateral raise/ }));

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

test("Swap exercise opens the swap sheet; Cancel goes back to All sets", async () => {
  const user = userEvent.setup();
  await openWorkout();

  await user.click(screen.getByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  expect(within(swap).getByText("No substitutes for this exercise.")).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "All sets" })).not.toBeInTheDocument();

  await user.click(within(swap).getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("dialog", { name: "All sets" })).toBeVisible();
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
  await inTurn(() => forgetSession(SESSION)); // the other tab: the same storage

  await user.click(screen.getByRole("button", { name: "Set done" }));

  expect(await screen.findByText("Could not save on this phone")).toBeVisible();
});

describe("leaving with changes this phone could not store", () => {
  const question = () =>
    screen.findByRole("alertdialog", { name: "Your last changes are not saved" });
  const noQuestion = () => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  const setsStored = async () => (await (await db()).getAllKeys("sets")).length;
  /** The message shows, and no save is left waiting (the reward saves once more by itself). */
  const unsaved = async () => {
    const message = await screen.findByText("Could not save on this phone");
    await act(() => inTurn(async () => undefined));
    return message;
  };

  /** Each way out, from a workout with one set, the last save of which failed. */
  const ways = [
    {
      way: "Leave",
      async open() {
        const view = await openWorkout();
        const full = storageFails("sessions", "sets");
        fireEvent.click(screen.getByRole("button", { name: "Set done" }));
        await unsaved();
        return { ...view, full, exit: () => screen.getByRole("link", { name: "Leave workout" }) };
      },
      // The rest goes on behind the question; ending it is a change like any other.
      change: () => fireEvent.click(screen.getByRole("button", { name: "Skip rest" })),
    },
    {
      way: "Done",
      async open() {
        const view = await openWorkout();
        const full = storageFails("sessions", "sets");
        fireEvent.click(screen.getByRole("button", { name: "Set done" }));
        fireEvent.click(await screen.findByRole("button", { name: "Skip rest" }));
        fireEvent.click(await screen.findByRole("button", { name: "All sets" }));
        fireEvent.click(screen.getByRole("button", { name: "Skip exercise" }));
        await unsaved();
        return { ...view, full, exit: () => screen.getByRole("button", { name: "Done" }) };
      },
      change: () => fireEvent.click(screen.getByRole("button", { name: "Done" })),
    },
  ];

  describe.each(ways)("$way", ({ open, change }) => {
    test("the save works on the second try: no question, nothing lost", async () => {
      const user = userEvent.setup();
      const { router, full, exit } = await open();
      full.mockRestore();

      await user.click(exit());

      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      noQuestion();
      expect(await setsStored()).toBe(1);
    });

    test("it fails again: Stay (also Escape) keeps everything, and a later save works", async () => {
      const user = userEvent.setup();
      const { router, full, exit } = await open();

      await user.click(exit());
      const dialog = await question();
      expect(dialog).toHaveTextContent(
        "This phone could not store them. If you leave now, they are lost.",
      );
      expect(within(dialog).getByRole("button", { name: "Stay" })).toHaveFocus();
      await user.keyboard("{Escape}");
      await waitFor(noQuestion);
      expect(exit()).toHaveFocus();

      await user.click(exit()); // it asks every time
      await user.click(within(await question()).getByRole("button", { name: "Stay" }));
      await waitFor(noQuestion);
      expect(router.state.location.pathname).toBe(`/workout/${SESSION}`);
      expect(await unsaved()).toBeVisible();

      full.mockRestore();
      change();
      await waitFor(async () => expect(await setsStored()).toBe(1));
    });

    test("it fails again: Leave anyway leaves", async () => {
      const user = userEvent.setup();
      const { router, exit } = await open();

      await user.click(exit());
      await user.click(within(await question()).getByRole("button", { name: "Leave anyway" }));

      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      await waitFor(noQuestion);
      expect(syncer.status().unsaved).toBe(false);
    });
  });

  test("the workout's keys do nothing behind the question: Enter presses Stay", async () => {
    const user = userEvent.setup();
    await openWorkout();
    storageFails("sessions", "sets");
    await user.click(screen.getByRole("button", { name: "More weight" }));
    await unsaved();
    await user.click(screen.getByRole("link", { name: "Leave workout" })); // with the mouse
    expect(within(await question()).getByRole("button", { name: "Stay" })).toHaveFocus();
    const weight = screen.getByLabelText<HTMLInputElement>("weight").value;
    const reps = screen.getByLabelText<HTMLInputElement>("reps").value;

    await user.keyboard("{ArrowUp}{Shift>}{ArrowDown}{/Shift}");
    expect(screen.getByLabelText("weight")).toHaveValue(weight);
    expect(screen.getByLabelText("reps")).toHaveValue(reps);

    await user.keyboard("{Enter}");
    await waitFor(noQuestion);
    expect(play).not.toHaveBeenCalled(); // no Set done
    expect(screen.getByText("Set 1 of 3")).toBeVisible();
  });

  let free = () => {};
  afterEach(() => free()); // a failed test does not hold up the next one
  /** This phone's storage is busy with something else until `go`. */
  function storageBusy() {
    const busy = new Promise<void>((resolve) => (free = resolve));
    void inTurn(() => busy);
    return () => act(async () => free());
  }
  const longer = { timeout: 3000 }; // than the tap waits

  test("storage is slow but everything is saved: it leaves without a question", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    await act(() => inTurn(async () => undefined));
    const go = storageBusy();

    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"), longer);
    noQuestion();
    await go();
  });

  test("a slow save: it asks, and once the save works it leaves as asked", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    await act(() => inTurn(async () => undefined));
    const go = storageBusy();
    await user.click(screen.getByRole("button", { name: "Set done" }));

    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await screen.findByRole("alertdialog", { name: "Your last changes are not saved" }, longer);
    expect(router.state.location.pathname).toBe(`/workout/${SESSION}`);

    await go();
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    noQuestion();
    expect(await setsStored()).toBe(1);
  });

  test("a save still under way that then fails: it asks", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    await act(() => inTurn(async () => undefined));
    const go = storageBusy();
    storageFails("sessions", "sets");
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await go();

    expect(await question()).toBeVisible();
    expect(router.state.location.pathname).toBe(`/workout/${SESSION}`);
  });

  test("a double tap on Leave asks once", async () => {
    const { router } = await openWorkout();
    storageFails("sessions", "sets");
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await unsaved();
    const leave = screen.getByRole("link", { name: "Leave workout" });
    fireEvent.click(leave);
    const dialog = await question();
    const go = storageBusy(); // the second tap is still being looked at when Stay is pressed
    fireEvent.click(leave);

    fireEvent.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(noQuestion);
    await go();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    noQuestion();

    fireEvent.click(leave); // the next tap asks again, and its answer counts
    fireEvent.click(within(await question()).getByRole("button", { name: "Leave anyway" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  test("the browser's Back asks too", async () => {
    // Today, then the workout, numbered as the router numbers the pages it opens.
    window.history.replaceState({ __TSR_index: 0, __TSR_key: "today" }, "", "/");
    window.history.pushState({ __TSR_index: 1, __TSR_key: "workout" }, "", `/workout/${SESSION}`);
    const { router } = await openWorkout(benchWorkout(), "Bench press", createBrowserHistory());
    storageFails("sessions", "sets");
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await unsaved();

    window.history.back();
    fireEvent.click(within(await question()).getByRole("button", { name: "Stay" }));

    await waitFor(noQuestion);
    await waitFor(() => expect(window.location.pathname).toBe(`/workout/${SESSION}`));
    expect(router.state.location.pathname).toBe(`/workout/${SESSION}`);
    router.history.destroy();
  });

  test("Back twice is one question, and Stay puts the address back", async () => {
    window.history.replaceState({ __TSR_index: 0, __TSR_key: "plan" }, "", "/plan");
    window.history.pushState({ __TSR_index: 1, __TSR_key: "today" }, "", "/");
    window.history.pushState({ __TSR_index: 2, __TSR_key: "workout" }, "", `/workout/${SESSION}`);
    const { router } = await openWorkout(benchWorkout(), "Bench press", createBrowserHistory());
    storageFails("sessions", "sets");
    fireEvent.click(screen.getByRole("button", { name: "Set done" }));
    await unsaved();

    window.history.back();
    await question();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe("/plan"));
    fireEvent.click(within(await question()).getByRole("button", { name: "Stay" }));

    await waitFor(() => expect(window.location.pathname).toBe(`/workout/${SESSION}`));
    noQuestion();
    expect(router.state.location.pathname).toBe(`/workout/${SESSION}`);
    router.history.destroy();
  });

  test("deleted in another tab: Leave anyway is the way out", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    await inTurn(() => forgetSession(SESSION));
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await unsaved();

    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await user.click(within(await question()).getByRole("button", { name: "Leave anyway" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  test("saved here but not sent: Leave and Done ask nothing", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkout();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await user.click(screen.getByRole("button", { name: "Set done" }));
    await user.click(screen.getByRole("link", { name: "Leave workout" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    noQuestion();

    await act(() => router.navigate({ to: "/workout/$sessionId", params: { sessionId: SESSION } }));
    await user.click(await screen.findByRole("button", { name: "Skip rest" }));
    await user.click(await screen.findByRole("button", { name: "All sets" }));
    await user.click(screen.getByRole("button", { name: "Skip exercise" }));
    await user.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    noQuestion();
    expect(await setsStored()).toBe(1);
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
