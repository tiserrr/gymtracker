// A past workout opened from Progress (spec §4.6, picture past-workout-phone).
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { rememberUser } from "../../offline/db";
import { setsAlone } from "../../offline/queue";
import { syncer, type SyncIn, toSessionUpsert, toSetUpsert } from "../../offline/sync";
import { Notices } from "../../components/Notices";
import { clearNotices } from "../../lib/notices";
import { userDeleted } from "../../test/deletes";
import { liftOf, strength, type WallAnswer, wallStack, wallView } from "../../test/progressServer";
import { fakeMe, json, renderScreen } from "../../test/render";
import { syncRows } from "../../test/syncServer";
import { benchWorkout, exerciseSummary } from "../../test/workoutFixtures";
import { createWorkout, type LoggedSet, reduce, type WorkoutState } from "../workout/workoutMachine";
import { saveChange } from "../workout/workoutStore";
import { ProgressScreen } from "./ProgressScreen";

const ID = "w-2026-12-09";
const OLDER = "w-2026-12-02";
const T0 = Date.UTC(2026, 11, 9, 17, 0, 0);
const NAMES: Record<string, [string, string]> = {
  rdl: ["Romanian deadlift", "weight_reps"],
  row: ["One-arm row", "weight_reps"],
  plank: ["Plank", "time"],
  pushup: ["Push-up", "reps"],
  carry: ["Sled push", "distance"],
};

function logged(slug: string, index: number, over: Partial<LoggedSet> = {}): LoggedSet {
  const at = T0 + (Object.keys(NAMES).indexOf(slug) * 10 + index) * 60_000;
  return {
    id: `${slug}-${index}${over.side ?? ""}`,
    stepKey: null,
    itemId: `i-${slug}`,
    sectionId: "s-main",
    slug,
    setIndex: index,
    kind: "working",
    side: null,
    kg: null,
    reps: null,
    duration_s: null,
    distance_m: null,
    pain: 7,
    note: null,
    restTakenS: null,
    startedAt: at,
    completedAt: at + 30_000,
    updatedAt: at + 30_000,
    removed: false,
    ...over,
  };
}

/** What the server says besides the sets: who logged it and how long it took. */
let told = { logged_by: null as string | null, seconds: 57 * 60 };
afterEach(() => void (told = { logged_by: null, seconds: 57 * 60 }));

const TWO = [
  logged("rdl", 0, { kg: "65.000", reps: 8 }),
  logged("rdl", 1, { kg: "70.000", reps: 8 }),
  logged("plank", 0, { duration_s: 40 }),
];

/** "Day B" of 9 December with these sets, and an older workout beside it. */
function serve(sets: LoggedSet[] = TWO, me: unknown = fakeMe) {
  const rows = syncRows();
  const base = createWorkout({ owner: fakeMe.id, sessionId: ID, planId: "plan-1", prepared: benchWorkout() });
  const session = toSessionUpsert({
    ...base,
    status: "finished",
    startedAt: T0,
    endedAt: T0 + 57 * 60_000,
    sessionUpdatedAt: T0 + 57 * 60_000,
  } as WorkoutState);
  rows.sync({
    sessions: [{ ...session, workout_name: "Day B" }],
    sets: sets.map((set) => toSetUpsert(set, ID)),
  });
  const server = { ...rows, offline: false, broken: false, refuseDelete: false, asked: [] as string[], slow: null as Promise<void> | null };
  const live = () => [...rows.sets.values()].filter((row) => !row.deleted && row.kind === "working");
  const wall = (): Partial<WallAnswer> => {
    const here = rows.sessions.has(ID) && live().length > 0;
    const stack = { ...wallStack("2026-12-09", live().map((r) => r.exercise_slug)), workout_name: "Day B" };
    return { stacks: [wallStack("2026-12-02", ["rdl"]), ...(here ? [stack] : [])], volume_kg: "0" };
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), "http://localhost");
      server.asked.push(pathname);
      if (server.offline) throw new TypeError("Failed to fetch");
      const last = pathname.split("/").at(-1)!;
      if (pathname === "/api/v1/auth/me") return json(me);
      if (pathname === "/api/v1/sync") return json(rows.sync(JSON.parse(String(init!.body)) as SyncIn));
      if (pathname === "/api/v1/progress/strength") return json(strength({ workouts: 2 }));
      if (pathname === "/api/v1/progress/wall") return json(wallView(wall()));
      if (pathname.startsWith("/api/v1/progress/exercises/")) {
        return json(liftOf([{ date: "2026-12-09", kg: 70, reps: 8 }], {}, {}));
      }
      if (pathname.startsWith("/api/v1/exercises/")) {
        const [name, measure] = NAMES[last] ?? [last, "reps"];
        return json({ ...exerciseSummary(last, name, measure), images: [] });
      }
      const missing = json({ error: { code: "session_not_found", detail: null } }, 404);
      if (server.broken) return json({ error: { code: "broken", detail: null } }, 500);
      if (init?.method === "DELETE") {
        if (server.refuseDelete) return json({ error: { code: "no", detail: null } }, 409);
        return rows.remove(last) ? new Response(null, { status: 204 }) : missing;
      }
      if (last === "summary") {
        const before = { side: null, duration_s: null, distance_m: null, pain: null };
        const last_sets = [{ ...before, set_index: 0, kg: "62.500", reps: 8 }];
        return json({ duration_s: told.seconds, items: [{ exercise_slug: "rdl", last_sets }] });
      }
      // A lift's sessions are named "s-<day>" in the invented answers.
      const detail = rows.detail(last === "s-2026-12-09" ? ID : last);
      await server.slow;
      return detail ? json({ ...detail, logged_by: told.logged_by }) : missing;
    }),
  );
  return server;
}

async function screenAt(url = "/progress?view=wall", me: unknown = fakeMe) {
  await rememberUser(me as Parameters<typeof rememberUser>[0]);
  const result = renderScreen(
    <>
      <ProgressScreen />
      <Notices />
    </>,
    "/progress",
    url,
  );
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

const stack = () => screen.findByRole("button", { name: /^Day B, 9 December/ });
const sheet = () => screen.findByRole("dialog", { name: "Day B, 9 December" });

async function openSheet(me: unknown = fakeMe) {
  const user = userEvent.setup();
  const result = await screenAt("/progress?view=wall", me);
  await user.click(await stack());
  const dialog = await sheet();
  await within(dialog).findByRole("button", { name: "Delete this workout" });
  return { user, dialog, ...result };
}

const rowsOf = (dialog: HTMLElement, name: string) =>
  within(within(dialog).getByRole("list", { name: `Sets of ${name}` }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

afterEach(() => act(() => clearNotices()));

test("a stack opens its workout: length, sets, weight, each set and last time, no pain", async () => {
  serve();
  const { user, dialog } = await openSheet();
  expect(within(dialog).getByText("57 minutes, 3 sets, 1.1 tonnes")).toBeInTheDocument();
  expect(await within(dialog).findByRole("heading", { name: "Romanian deadlift" })).toBeInTheDocument();
  expect(rowsOf(dialog, "Romanian deadlift")).toEqual([
    "165 × 8Last time 62.5 × 8done",
    "270 × 8done",
  ]);
  expect(rowsOf(dialog, "Plank")).toEqual(["140 sdone"]);
  expect(dialog).not.toHaveTextContent(/pain|Logged by/i);
  expect(within(dialog).queryByText("Not synced yet")).not.toBeInTheDocument();

  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(await stack()).toHaveFocus();
});

test("one that an agent logged says so, leaves out a length nobody told, and can be deleted", async () => {
  told = { logged_by: "<b>Claude</b>", seconds: 0 };
  serve();
  const { dialog } = await openSheet();
  expect(within(dialog).getByText("3 sets, 1.1 tonnes")).toBeInTheDocument();
  expect(within(dialog).getByText("Logged by <b>Claude</b>")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Delete this workout" })).toBeEnabled();
});

test("each kind of set reads as in All sets, in pounds too; two sides are one set", async () => {
  const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };
  serve([
    logged("rdl", 0, { kind: "warmup", kg: "20.000", reps: 10 }),
    logged("rdl", 0, { id: "rdl-w", kg: "61.235", reps: 8 }),
    logged("row", 0, { side: "right", kg: "45.359", reps: 10 }),
    logged("row", 0, { side: "left", kg: "45.359", reps: 10, completedAt: T0 + 12 * 60_000 }),
    logged("pushup", 0, { reps: 12 }),
    logged("carry", 0, { distance_m: 40 }),
  ], lb);
  const { dialog } = await openSheet(lb);
  // 135 lb × 8 and 100 lb × 10 twice: 3080 lb.
  expect(within(dialog).getByText("57 minutes, 4 sets, 1.5 tons")).toBeInTheDocument();
  await within(dialog).findByRole("heading", { name: "Sled push" });
  expect(rowsOf(dialog, "Romanian deadlift")).toEqual([
    "144.1 × 10, warm-updone",
    "1135 × 8Last time 137.8 × 8done",
  ]);
  expect(rowsOf(dialog, "One-arm row")).toEqual(["1100 × 10, rightdone", "1100 × 10, leftdone"]);
  expect(rowsOf(dialog, "Push-up")).toEqual(["112 repsdone"]);
  expect(rowsOf(dialog, "Sled push")).toEqual(["140 mdone"]);
});

test("a row of a lift's recent sessions opens it too", async () => {
  serve();
  const user = userEvent.setup();
  await screenAt("/progress?view=strength&lift=rdl");
  const opener = await screen.findByRole("button", { name: "Open the workout of 9 Dec" });
  await user.click(opener);
  const dialog = await sheet();
  expect(await within(dialog).findByText(/^57 minutes/)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(opener).toHaveFocus();
});

test("a fix shows at once without signal, and goes with every figure asked again later", async () => {
  const server = serve();
  const { user, dialog } = await openSheet();
  server.offline = true;
  await user.click(within(dialog).getByRole("button", { name: /70 × 8/ }));
  await user.click(within(dialog).getByRole("button", { name: "More weight" }));
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  const row = await within(dialog).findByRole("button", { name: /72\.5 × 8/ });
  expect(row).toHaveFocus();
  expect(await within(dialog).findByText("Not synced yet")).toBeInTheDocument();
  expect(within(dialog).getByText("57 minutes, 3 sets, 1.1 tonnes")).toBeInTheDocument();

  server.offline = false;
  server.asked.length = 0;
  await act(() => syncer.retryNow());
  await waitFor(() => expect(within(dialog).queryByText("Not synced yet")).not.toBeInTheDocument());
  expect(within(dialog).getByRole("button", { name: /72\.5 × 8/ })).toBeInTheDocument();
  await waitFor(() =>
    expect(server.asked).toEqual(
      expect.arrayContaining(["/api/v1/progress/strength", "/api/v1/progress/wall", `/api/v1/sessions/${ID}`]),
    ),
  );
  expect(await setsAlone(ID)).toEqual([]);
});

test("the last set of an exercise takes its heading along, and Undo brings it back", async () => {
  serve();
  const { user, dialog } = await openSheet();
  await user.click(within(dialog).getByRole("button", { name: /40 s/ }));
  await user.click(within(dialog).getByRole("button", { name: "Remove set" }));
  await waitFor(() =>
    expect(within(dialog).queryByRole("heading", { name: "Plank" })).not.toBeInTheDocument(),
  );
  expect(within(dialog).getByRole("button", { name: /70 × 8/ })).toHaveFocus();
  expect(screen.getAllByText("Set removed")).toHaveLength(1);
  await user.click(within(dialog).getByRole("button", { name: "Undo" }));
  const back = await within(dialog).findByRole("button", { name: /40 s/ });
  await waitFor(() => expect(back).toHaveFocus());
  expect(within(dialog).getByRole("heading", { name: "Plank" })).toBeInTheDocument();
});

test("Undo is still there once the sheet is closed", async () => {
  const server = serve();
  const { user, dialog } = await openSheet();
  await user.click(within(dialog).getByRole("button", { name: /40 s/ }));
  await user.click(within(dialog).getByRole("button", { name: "Remove set" }));
  await within(dialog).findByText("Set removed");
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(server.sets.get("plank-0")!.deleted).toBe(false));
});

test("with its last set gone the stack goes, and the focus has a place", async () => {
  serve([logged("plank", 0, { duration_s: 40 })]);
  const { user, dialog } = await openSheet();
  await user.click(within(dialog).getByRole("button", { name: /40 s/ }));
  await user.click(within(dialog).getByRole("button", { name: "Remove set" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Day B/ })).not.toBeInTheDocument());
  expect(within(dialog).getByText("57 minutes")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
});

describe("delete", () => {
  async function ask() {
    const opened = await openSheet();
    await opened.user.click(within(opened.dialog).getByRole("button", { name: "Delete this workout" }));
    const question = await screen.findByRole("alertdialog", { name: "Delete this workout?" });
    return { ...opened, question };
  }

  test("asks first; Keep goes back to the workout", async () => {
    const server = serve();
    const { user, question } = await ask();
    expect(within(question).getByText("Its sets and records go too. This cannot be undone.")).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Keep" }));
    expect(await sheet()).toBeInTheDocument();
    expect(server.sessions.has(ID)).toBe(true);
  });

  test("then the stack is gone, it says so, and the figures are asked again", async () => {
    const server = serve();
    const { user, question } = await ask();
    server.asked.length = 0;
    await user.click(within(question).getByRole("button", { name: "Delete workout" }));
    expect(await screen.findByText("Deleted Day B, 9 December.")).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^Day B/ })).not.toBeInTheDocument();
    expect(server.sessions.has(ID)).toBe(false);
    await waitFor(() => expect(server.asked).toContain("/api/v1/progress/wall"));
    expect(screen.queryByRole("button", { name: /^Day B/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Day A, 2 December/ })).toBeInTheDocument();
  });

  test("refused: it says so, and the workout and its waiting fix are still here", async () => {
    const server = serve();
    const opened = await openSheet();
    const { user, dialog } = opened;
    server.offline = true;
    await user.click(within(dialog).getByRole("button", { name: /70 × 8/ }));
    await user.click(within(dialog).getByRole("button", { name: "More weight" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByText("Not synced yet");
    server.offline = false;
    server.refuseDelete = true;
    await user.click(within(dialog).getByRole("button", { name: "Delete this workout" }));
    const question = await screen.findByRole("alertdialog");
    await user.click(within(question).getByRole("button", { name: "Delete workout" }));
    expect(await within(question).findByText(/^It could not be deleted\. It is still here\./)).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Keep" }));
    expect(await within(await sheet()).findByRole("button", { name: /72\.5 × 8/ })).toBeInTheDocument();
    expect(await stack()).toBeInTheDocument();
  });
});

test("the note has its place kept, so the rows do not move when it comes", async () => {
  serve();
  const { dialog } = await openSheet();
  const note = within(dialog).getByRole("status");
  expect(note).toBeEmptyDOMElement(); // nothing is read out, and there from the start
  expect(note).toHaveAttribute("data-room", "Not synced yet");
});

test("an editor left open while the answer of a weak signal comes keeps what was typed, no more", async () => {
  const server = serve([logged("plank", 0, { duration_s: 40 })]);
  const user = userEvent.setup();
  let state = createWorkout({ owner: fakeMe.id, sessionId: ID, planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "b-1" }, T0 + 60_000);
  state = reduce(state, { type: "FINISH" }, T0 + 5 * 60_000);
  await screenAt();
  await saveChange(null, state);
  await syncer.syncNow();
  const mine = server.sets.get("b-1")!;
  const later = new Date(Date.now() + 1000).toISOString();
  server.sets.set("b-1", { ...mine, weight_kg: "70.000", client_updated_at: later });
  let answer = () => {};
  server.slow = new Promise((resolve) => (answer = resolve));
  await user.click(await stack());
  const dialog = await sheet();
  await user.click(await within(dialog).findByRole("button", { name: /52\.5 × 8/ }, { timeout: 3000 }));
  await user.click(within(dialog).getByRole("button", { name: "Fewer reps" }));
  act(() => answer());
  await within(dialog).findByRole("button", { name: /70 × 8/ });
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByRole("button", { name: /70 × 7/ })).toBeInTheDocument();
  await waitFor(() => expect(server.sets.get("b-1")).toMatchObject({ weight_kg: "70.000", reps: 7 }));
});

describe("Undo that cannot be stored", () => {
  const fillPhone = () =>
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  async function removeOne() {
    const server = serve();
    const opened = await openSheet();
    const answers = () => server.asked.filter((path) => path === `/api/v1/sessions/${ID}`).length;
    const before = answers();
    await opened.user.click(within(opened.dialog).getByRole("button", { name: /40 s/ }));
    await opened.user.click(within(opened.dialog).getByRole("button", { name: "Remove set" }));
    await within(opened.dialog).findByText("Set removed");
    await waitFor(() => expect(server.sets.get("plank-0")!.deleted).toBe(true));
    // The sheet asks again after the sync. That is over before a test goes on: an answer with the
    // workout that was asked for after a delete would undo the delete (marks.ts).
    await waitFor(() => expect(answers()).toBeGreaterThan(before));
    await waitFor(() => expect(opened.queryClient.isFetching()).toBe(0));
    return { server, ...opened };
  }
  /** Deleted in another tab: gone from the server, and marked on this phone. */
  async function deletedInAnotherTab(server: ReturnType<typeof serve>) {
    server.remove(ID);
    await userDeleted(ID);
  }

  test("is offered again in the sheet", async () => {
    const { user, dialog } = await removeOne();
    const put = fillPhone();
    await user.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not save on this phone");
    put.mockRestore();
    await user.click(await within(dialog).findByRole("button", { name: "Undo" }));
    expect(await within(dialog).findByRole("button", { name: /40 s/ })).toBeInTheDocument();
  });

  test("and after the sheet is closed", async () => {
    const { user, dialog, server } = await removeOne();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    const put = fillPhone();
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Could not save on this phone")).toBeInTheDocument();
    put.mockRestore();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(server.sets.get("plank-0")!.deleted).toBe(false));
  });

  test.each(["Undo", "another change"])(
    "is not offered again once %s learns that the workout was deleted",
    async (by) => {
      const { user, dialog, server } = await removeOne();
      if (by === "another change") {
        await user.click(within(dialog).getByRole("button", { name: /70 × 8/ }));
      }
      await deletedInAnotherTab(server);
      await user.click(within(dialog).getByRole("button", { name: by === "Undo" ? "Undo" : "Save" }));
      expect(await within(dialog).findByText("This workout was deleted.")).toBeInTheDocument();
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    },
  );

  test("is not offered again once the server says that the workout was deleted", async () => {
    const { user, dialog, server, queryClient } = await removeOne();
    server.remove(ID);
    await act(() => queryClient.refetchQueries({ queryKey: ["progress"] }));
    expect(await within(dialog).findByText("This workout was deleted.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  test("says so when the workout was deleted meanwhile", async () => {
    const { user, dialog, server } = await removeOne();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await deletedInAnotherTab(server);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("This workout was deleted.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });
});

describe("states", () => {
  test("deleted on another device: a fix learns it and the sheet says so", async () => {
    const server = serve();
    const { user, dialog } = await openSheet();
    server.remove(ID);
    await user.click(within(dialog).getByRole("button", { name: /70 × 8/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("This workout was deleted.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Delete this workout" })).not.toBeInTheDocument();
    expect(await setsAlone(ID)).toEqual([]);
  });

  test("an error offers to try again", async () => {
    const server = serve();
    server.broken = true;
    const user = userEvent.setup();
    const { queryClient } = await screenAt();
    queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
    await user.click(await stack());
    const again = await within(await sheet()).findByRole("button", { name: "Try again" });
    server.broken = false;
    await user.click(again);
    expect(await within(await sheet()).findByText(/^57 minutes/)).toBeInTheDocument();
  });

  test("without signal and with nothing kept it says why", async () => {
    const server = serve();
    const user = userEvent.setup();
    const { queryClient } = await screenAt();
    queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
    const opener = await stack();
    server.offline = true;
    await user.click(opener);
    expect(
      await within(await sheet()).findByRole("heading", { name: "Could not reach GymTracker" }),
    ).toBeInTheDocument();
  });

  test("a workout still on this phone opens and is fixed without signal", async () => {
    const server = serve();
    let state = createWorkout({ owner: fakeMe.id, sessionId: OLDER, planId: "plan-1", prepared: benchWorkout() });
    state = reduce(state, { type: "START" }, T0);
    state = reduce(state, { type: "SET_DONE", setId: "b-1" }, T0 + 60_000);
    state = reduce(state, { type: "FINISH" }, T0 + 5 * 60_000);
    const user = userEvent.setup();
    await screenAt();
    const opener = await screen.findByRole("button", { name: /^Day A, 2 December/ });
    server.offline = true;
    await saveChange(null, state);
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Day A, 2 December" });
    expect(await within(dialog).findByText("5 minutes, 1 set, 0.4 tonnes")).toBeInTheDocument();
    expect(within(dialog).getByText("Not synced yet")).toBeInTheDocument();
    expect(rowsOf(dialog, "Bench press")).toEqual(["152.5 × 8Last time 50 × 10done"]);
    await user.click(within(dialog).getByRole("button", { name: /52\.5 × 8/ }));
    await user.click(within(dialog).getByRole("button", { name: "Remove set" }));
    await user.click(await within(dialog).findByRole("button", { name: "Undo" }));
    expect(await within(dialog).findByRole("button", { name: /52\.5 × 8/ })).toBeInTheDocument();
  });

  test("a phone that cannot store the fix says so and keeps what was typed", async () => {
    serve();
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole("button", { name: /70 × 8/ }));
    await user.click(within(dialog).getByRole("button", { name: "More weight" }));
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not save on this phone");
    put.mockRestore();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("button", { name: /72\.5 × 8/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });
});
