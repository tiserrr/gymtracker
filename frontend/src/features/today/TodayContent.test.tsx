// What Today shows and in which order (spec redesign §3, pictures today-*).
import { onlineManager } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { prepareQuery } from "../../api/queries";
import { weightGoal } from "../../lib/plates";
import type { Marks } from "../../lib/bests";
import { ask } from "../../offline/asks";
import { cachePrepared } from "../../offline/db";
import { userDate } from "../../offline/today";
import { setMeta } from "../../test/meta";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import {
  type Board,
  boardAnswer,
  dayB,
  PLAN_ID,
  type Today,
  todayAnswer,
  weekWorkout,
} from "../../test/todayFixtures";
import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { LiftField } from "../workout/LiftField";
import { createWorkout, currentStep } from "../workout/workoutMachine";
import { TodayScreen } from "./TodayScreen";

const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";
const BOARD = "GET /api/v1/progress/board";

const problem = (status: number, code: string) => json({ error: { code } }, status);

function screenWidth(wide: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches: wide,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

interface Answers {
  today?: Today;
  board?: () => Response | Promise<Response>;
  prepared?: () => Response | Promise<Response>;
  me?: typeof fakeMe;
}

function renderToday(answers: Answers = {}) {
  const board = answers.board ?? (() => json(boardAnswer()));
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(answers.today ?? todayAnswer()),
    "POST /api/v1/workouts/prepare": answers.prepared ?? (() => json(dayB())),
    [BOARD]: board,
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-gone", workout_name: "Old day" }),
  });
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, answers.me ?? fakeMe);
  return { ...result, fetchMock };
}

const asked = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/progress/board"));

const goalPlate = () =>
  screen.findByRole("img", { name: "Romanian deadlift, 80 kg plate, 5 kg to go" });

async function pieces() {
  return {
    title: await screen.findByRole("heading", { level: 1, name: "Day B" }),
    short: await screen.findByText(/^Back of the legs and shoulders, /),
    week: screen.getByText("Day A done. Day C is Friday."),
    plate: await goalPlate(),
    rows: await screen.findByText("Side plank"),
    nearly: screen.getByRole("heading", { level: 2, name: "Nearly yours" }),
    weeks: screen.getByRole("heading", { level: 2, name: "Last two weeks" }),
    won: screen.getByRole("heading", { level: 2, name: "22 plates won" }),
  };
}

test("on the phone: title, short line, week, plate, exercises, nearly, two weeks, won", async () => {
  renderToday();
  const p = await pieces();

  expect(p.short).toHaveTextContent("Back of the legs and shoulders, 58 min");
  expectInOrder(p.title, p.short, p.week, p.plate, p.rows, p.nearly, p.weeks, p.won);
  expect(screen.getByText("Each block is a set. Brass is a personal best.")).toBeVisible();
  expect(screen.getByText("5 kg to go")).toBeVisible();
  expect(screen.getByText("You're at 75 kg now")).toBeVisible();
  // The five newest of the six workouts, each one sentence.
  expect(screen.getAllByRole("img", { name: /^Day [ABC], / })).toHaveLength(5);
  expect(screen.queryByRole("img", { name: /^Day A, 1 December/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

test("on the desktop: a table, and each column in its order", async () => {
  screenWidth(true);
  renderToday();
  const p = await pieces();

  expect(p.short).toHaveTextContent("Back of the legs and shoulders, about 58 minutes");
  const table = screen.getByRole("table");
  expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
    "Exercise",
    "Last time",
    "Today",
  ]);
  // Row by row, as the eye reads the two columns.
  expectInOrder(p.title, table, p.plate, p.weeks, p.nearly, p.won);
  expect(screen.getAllByRole("img", { name: /^Day [ABC], / })).toHaveLength(6);
  expect(screen.getByText("You're at 75 kg. Reach 80 and this plate is yours.")).toBeVisible();
  expect(within(table).getByRole("row", { name: /Warm-up/ })).toHaveTextContent(
    "Warm-up6 quick moves8 min",
  );
});

test("a row: photo, name, last time and the best of today's suggested sets", async () => {
  renderToday();

  const row = (await screen.findByText("Romanian deadlift", { selector: ".today-row__name" }))
    .closest("li")!;
  expect(within(row).getByText("Last time 75 × 7")).toBeVisible();
  expect(within(row).getByText("75 × 8")).toBeVisible();
  expect(row.querySelector(".photo")).not.toBeNull();

  const plank = screen.getByText("Side plank").closest("li")!;
  expect(within(plank).getByText("Last time 35 s")).toBeVisible();
  expect(within(plank).getByText("35 s")).toBeVisible();

  // Never done: the plan's figures, and no empty "Last time".
  const pull = screen.getByText("Face pull").closest("li")!;
  expect(within(pull).getByText("20 × 12")).toBeVisible();
  expect(pull).not.toHaveTextContent("Last time");
});

test("a superset is marked once, and the warm-up is one row", async () => {
  renderToday();

  const pull = (await screen.findByText("Face pull")).closest("li")!;
  expect(within(pull).getByText("Superset with Lateral raise")).toBeVisible();
  expect(screen.getAllByText(/superset with/i)).toHaveLength(1);

  const warmup = screen.getByText("Warm-up").closest("li")!;
  expect(within(warmup).getByText("6 quick moves")).toBeVisible();
  expect(within(warmup).getByText("8 min")).toBeVisible();
  expect(screen.queryByText("Move 1")).not.toBeInTheDocument();
});

test("without notes the short line is the first three exercises, not the warm-up", async () => {
  renderToday({ prepared: () => json(dayB("")) });

  expect(
    await screen.findByText("Romanian deadlift, Face pull and Lateral raise, 58 min"),
  ).toBeVisible();
});

test("mobility work is not one of the three while there are others", async () => {
  const workout = dayB("");
  const rdl = workout.items.find((i) => i.item_id === "i-rdl")!;
  rdl.exercise = { ...rdl.exercise!, pattern: "mobility" };
  renderToday({ prepared: () => json(workout) });

  expect(await screen.findByText("Face pull, Lateral raise and Side plank, 58 min")).toBeVisible();
});

// Long names are cut at a word, and the cut must not stop on what joins them.
test("a short line cut after the joining word ends before it", async () => {
  const names = ["Barbell Incline Bench Press", "Seated Cable Rows", "Hyperextensions"];
  const ids = ["i-1", "i-2", "i-3"];
  const workout = prepared(
    ids.map((id, i) => exerciseItem(id, `slug_${i}`, [repsSet(`p${i}`, 90)])),
    ids.map((id, i) => preparedItem(id, `slug_${i}`, names[i]!)),
  );
  renderToday({ prepared: () => json(workout) });

  expect(
    await screen.findByText(/^Barbell Incline Bench Press, Seated Cable Rows…, /),
  ).toBeVisible();
});

test("a deleted exercise has its slug made readable, with initials for its photo", async () => {
  const workout = prepared(
    [exerciseItem("i-1", "cable_row", [repsSet("p1", 90)])],
    [preparedItem("i-1", "cable_row", "x", { exercise: null })],
  );
  renderToday({ prepared: () => json(workout) });

  const row = (await screen.findByText("Cable row", { selector: ".today-row__name" }))
    .closest("li")!;
  expect(row.querySelector(".photo--disc")).toHaveTextContent("CR");
});

test("an empty workout says what to do and offers no Start", async () => {
  renderToday({ prepared: () => json(prepared([], [])) });

  expect(await screen.findByText("Nothing in this workout yet")).toBeVisible();
  expect(screen.getByRole("link", { name: "Open the plan" })).toHaveAttribute(
    "href",
    `/plan/${PLAN_ID}`,
  );
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();
});

test("a waiting workout opens its short line with Ready when you are", async () => {
  screenWidth(true);
  renderToday({
    today: todayAnswer({
      workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "waiting" }],
    }),
  });

  expect(
    await screen.findByText(
      "Ready when you are. Back of the legs and shoulders, about 58 minutes",
    ),
  ).toBeVisible();
});

const nothingPlanned = todayAnswer({
  workouts: [],
  week: [
    weekWorkout("w-a", "Day A", "done", { weekday: 0, done_on: "2026-12-14" }),
    weekWorkout("w-b", "Day B", "done", { done_on: "2026-12-16" }),
    weekWorkout("w-c", "Day C", "upcoming", { weekday: 4, predicted_s: 2640 }),
  ],
  done_this_week: 2,
});

test("nothing planned: the next workout, its day and To beat it", async () => {
  screenWidth(true);
  const { fetchMock } = renderToday({ today: nothingPlanned });

  expect(await screen.findByRole("heading", { level: 1, name: "Next is Day C" })).toBeVisible();
  expect(
    await screen.findByText("Friday. Back of the legs and shoulders, about 44 minutes"),
  ).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "To beat it" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Today" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start it now" })).toHaveClass("button--secondary");
  await waitFor(() => expect(asked(fetchMock)).toEqual([`/api/v1/progress/board?plan_id=${PLAN_ID}&workout_id=w-c`]));
});

test("a resumed workout that left the week asks for the figures without it", async () => {
  const { fetchMock } = renderToday({
    today: todayAnswer({ active_session_id: SESSION_ID }),
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Old day" })).toBeVisible();
  await goalPlate();
  expect(asked(fetchMock)).toEqual(["/api/v1/progress/board"]);
  expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
});

test("a plan without weekdays counts the week", async () => {
  renderToday({
    today: todayAnswer({
      workouts: [
        { workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "next_in_rotation" },
      ],
      next: null,
      done_this_week: 2,
    }),
  });

  expect(await screen.findByText("2 workouts this week")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeVisible();
});

test("a lighter week says so", async () => {
  renderToday({ prepared: () => json({ ...dayB(), deload_week: true }) });

  expect(await screen.findByText("Deload week: fewer sets than usual.")).toBeVisible();
});

test("plates won: named, newest first, with a way to all of them", async () => {
  renderToday();

  await goalPlate();
  expect(screen.getByRole("img", { name: "Leg press, 130 kg plate, won" })).toBeVisible();
  expect(screen.getByRole("img", { name: "First workout plate, won" })).toBeVisible();
  expect(screen.getByRole("img", { name: "50 tonnes plate, won" })).toBeVisible();
  expect(screen.getByRole("link", { name: "See all" })).toHaveAttribute(
    "href",
    "/progress?view=plates",
  );
  expect(screen.getByRole("img", { name: "Dumbbell row, 25 kg plate, 1 kg to go" })).toBeVisible();
  expect(screen.getByText("2.5 kg to go")).toBeVisible();
});

test("before the first workout nothing is empty: no sections, the workouts plate", async () => {
  renderToday({
    board: () =>
      json(
        boardAnswer({
          goal: {
            family: "workouts",
            slug: null,
            name: null,
            next: "1",
            now: "0",
            to_go: "1",
            fraction: 0,
          },
          nearly: [],
          stacks: [],
          plates: [],
          plates_total: 0,
        }),
      ),
  });

  expect(
    await screen.findByRole("img", { name: "First workout plate, 1 workout to go" }),
  ).toBeVisible();
  expect(screen.getByText("1 workout to go")).toBeVisible();
  expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
  expect(screen.queryByText(/You're at/)).not.toBeInTheDocument();
  // Lettered over the top, as in the picture.
  expect(document.querySelector(".plate textPath")).toHaveTextContent("FIRST WORKOUT");
});

test("the workout and Start do not wait for the figures", async () => {
  renderToday({ board: () => new Promise(() => {}) });

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeVisible();
  expect(await screen.findByText("Side plank")).toBeVisible();
});

test("figures that failed: a sentence and Try again where they would be", async () => {
  const user = userEvent.setup();
  let fails = true;
  const { router } = renderToday({
    board: () => (fails ? problem(500, "server_error") : json(boardAnswer())),
  });

  expect(await screen.findByText("Your plates and blocks did not load.")).toBeVisible();
  expect(await screen.findByText("Side plank")).toBeVisible();
  fails = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await goalPlate()).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Start workout" }));
  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

test("exercises that failed: a sentence and Try again, and the figures stay", async () => {
  const user = userEvent.setup();
  let fails = true;
  renderToday({
    prepared: () => (fails ? problem(500, "server_error") : json(dayB())),
  });

  expect(await screen.findByText("The exercises did not load.")).toBeVisible();
  expect(await goalPlate()).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeVisible();
  fails = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Side plank")).toBeVisible();
});

test("without signal: the kept exercises and figures, and a line that says so until it is back", async () => {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  await setMeta("today", { date: userDate(), today: todayAnswer(), finished: {} });
  await setMeta("board", { units: "kg", board: boardAnswer(), folds: {} });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const { queryClient } = renderScreen(<TodayScreen />);
  queryClient.setQueryData(ME_KEY, fakeMe);

  expect(await screen.findByText("Offline, saved here")).toBeVisible();
  expect(await screen.findByText("Side plank")).toBeVisible();
  expect(await screen.findByRole("heading", { name: "22 plates won" })).toBeVisible();

  stubFetch({
    "GET /api/v1/today": () => json(todayAnswer()),
    "POST /api/v1/workouts/prepare": () => json(dayB()),
    [BOARD]: () => json(boardAnswer()),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
  });
  await queryClient.refetchQueries();
  await waitFor(() => expect(screen.queryByText("Offline, saved here")).not.toBeInTheDocument());
});

test("on a later day without signal the figures are under the list", async () => {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  await setMeta("today", {
    date: userDate(Date.now() - 24 * 3_600_000),
    today: todayAnswer(),
    finished: {},
  });
  await setMeta("board", { units: "kg", board: boardAnswer(), folds: {} });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const { queryClient } = renderScreen(<TodayScreen />);
  queryClient.setQueryData(ME_KEY, fakeMe);

  const heading = await screen.findByRole("heading", { name: "Choose a workout" });
  const nearly = await screen.findByRole("heading", { name: "Nearly yours" });
  expectInOrder(heading, screen.getByRole("button", { name: /^Day B/ }), nearly);
  expect(screen.getByText("Offline, saved here")).toBeVisible();
});

// ---- One "to go" (spec §1): Today and Lift read the same facts and say the same words.

test.each(["kg", "lb"] as const)("Today and Lift say the same to go, in %s", async (units) => {
  const marks: Marks = {
    start_kg: "60.000",
    left_kg: "72.500",
    right_kg: "72.500",
    reps: 8,
    seconds: null,
    meters: null,
    sessions: 3,
  };
  const workout = prepared(
    [exerciseItem("i-1", "romanian_deadlift", [repsSet("p1", 90)])],
    [preparedItem("i-1", "romanian_deadlift", "Romanian deadlift", { marks })],
  );
  const goal = weightGoal(marks, "barbell", units)!;
  const me = { ...fakeMe, settings: { ...fakeMe.settings, units } };

  const lift = renderScreen(
    <LiftField
      state={createWorkout({ sessionId: SESSION_ID, planId: PLAN_ID, prepared: workout })}
      step={currentStep(
        createWorkout({ sessionId: SESSION_ID, planId: PLAN_ID, prepared: workout }),
      )!}
      units={units}
      onAdjust={() => {}}
      onSetDone={() => {}}
      onAllSets={() => {}}
      onAddSet={() => {}}
      onRemoveSet={() => {}}
    />,
  );
  const said = (await screen.findByRole("img", { name: /to go$/ })).getAttribute("aria-label");
  lift.unmount();

  // The board's strings, as the server sends this goal.
  renderToday({
    me,
    board: () =>
      json(
        boardAnswer({
          goal: {
            family: "weight",
            slug: "romanian_deadlift",
            name: "Romanian deadlift",
            next: String(goal.next),
            now: String(goal.now),
            to_go: String(goal.toGo),
            fraction: goal.fraction,
          },
          nearly: [],
          plates: [],
          stacks: [],
        }) satisfies Board,
      ),
  });
  expect(await screen.findByRole("img", { name: said! })).toBeVisible();
});

// ---- A Start that failed is said beside Start (also on a list of workouts to choose from).

async function failStart() {
  const user = userEvent.setup();
  let fails = false;
  const { queryClient } = renderToday({
    prepared: () => (fails ? problem(500, "server_error") : json(dayB())),
  });
  await screen.findByText("Side plank");
  fails = true;
  // The answer still fresh in memory is let go, so that Start asks again.
  queryClient.removeQueries({ queryKey: prepareQuery(PLAN_ID, "w-b").queryKey, exact: true });
  await user.click(screen.getByRole("button", { name: "Start workout" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The workout could not be started.");
  return alert;
}

test("a failed Start is said in the phone's dock", async () => {
  expect((await failStart()).closest(".today__dock")).not.toBeNull();
});

test("a failed Start is said in the desktop's toolbar", async () => {
  screenWidth(true);
  expect((await failStart()).closest(".frame__tools")).not.toBeNull();
});

async function laterDayOffline() {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  await setMeta("today", {
    date: userDate(Date.now() - 24 * 3_600_000),
    today: todayAnswer(),
    finished: {},
  });
  await setMeta("board", { units: "kg", board: boardAnswer(), folds: {} });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  await screen.findByRole("heading", { name: "Choose a workout" });
  await screen.findByRole("heading", { name: "Nearly yours" });
  return result;
}

test("a failed Start from the list of workouts is said above the list", async () => {
  const user = userEvent.setup();
  await laterDayOffline();

  stubFetch({ "POST /api/v1/workouts/prepare": () => problem(500, "server_error") });
  await user.click(screen.getByRole("button", { name: /^Day B/ }));

  const alert = await screen.findByRole("alert");
  expectInOrder(alert, screen.getByRole("button", { name: /^Day B/ }));
});

test("the offline line goes once nothing on screen came from the phone", async () => {
  const { queryClient } = await laterDayOffline();
  expect(screen.getByText("Offline, saved here")).toBeVisible();

  // Signal is back, but the figures fail.
  stubFetch({
    "GET /api/v1/today": () => json(todayAnswer()),
    "POST /api/v1/workouts/prepare": () => json(dayB()),
    [BOARD]: () => problem(500, "server_error"),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
  });
  await queryClient.refetchQueries({ queryKey: ["today"] });

  expect(await screen.findByText("Your plates and blocks did not load.")).toBeVisible();
  expect(screen.queryByText("Offline, saved here")).not.toBeInTheDocument();
});

// Each of the two answers alone brings the line.
test.each([
  ["today", "GET /api/v1/today"],
  ["figures", BOARD],
])("the line shows when only the %s came from the phone", async (_, dead) => {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  await setMeta("today", { date: userDate(), today: todayAnswer(), finished: {} });
  await setMeta("board", { units: "kg", board: boardAnswer(), folds: {} });
  const routes: Parameters<typeof stubFetch>[0] = {
    "GET /api/v1/today": () => json(todayAnswer()),
    "POST /api/v1/workouts/prepare": () => json(dayB()),
    [BOARD]: () => json(boardAnswer()),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
  };
  routes[dead] = () => {
    throw new TypeError("Failed to fetch");
  };
  stubFetch(routes);
  const { queryClient } = renderScreen(<TodayScreen />);
  queryClient.setQueryData(ME_KEY, fakeMe);

  expect(await screen.findByText("Offline, saved here")).toBeVisible();
});

// ---- A session going on whose workout is not known: no other workout is shown with Resume.

test.each([
  ["still asked for", () => new Promise<Response>(() => {}), []],
  ["not found out", () => problem(500, "server_error"), ["/api/v1/progress/board"]],
])("while the open session's workout is %s, no workout is shown", async (_, answer, boards) => {
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(todayAnswer({ active_session_id: SESSION_ID })),
    "POST /api/v1/workouts/prepare": () => json(dayB()),
    [BOARD]: () => json(boardAnswer()),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
    [`GET /api/v1/sessions/${SESSION_ID}`]: answer,
  });
  renderScreen(<TodayScreen />).queryClient.setQueryData(ME_KEY, fakeMe);

  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  // The lookup reads the device before it asks the server. A test that ends before the request
  // is made leaves it to fail against the real fetch during teardown, and the figures, asked for
  // then, land on the next test's stub.
  await waitFor(() =>
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
      `/api/v1/sessions/${SESSION_ID}`,
    ),
  );
  if (boards.length > 0) expect(await goalPlate()).toBeVisible();
  expect(asked(fetchMock)).toEqual(boards);
  expect(screen.queryByText("Day B")).not.toBeInTheDocument();
  expect(screen.queryByText(/58 min/)).not.toBeInTheDocument();
  expect(screen.queryByText("Side plank")).not.toBeInTheDocument();
});

// ---- Warm-up, short line.

test.each(["General warm-up", "Warm up and mobility", "My WARMUP"])(
  "a section named %s is a warm-up",
  async (name) => {
    const workout = dayB();
    workout.session_template.workout.sections![0]!.name = name;
    renderToday({ prepared: () => json(workout) });

    expect(await screen.findByText("6 quick moves")).toBeVisible();
    expect(screen.queryByText("Move 1")).not.toBeInTheDocument();
  },
);

test.each([
  ["**Heavy day.**\nMore", "Heavy day"],
  ["## *Easy* does it", "Easy does it"],
  ["> - Read [the rules](https://example.test/x) first", "Read the rules first"],
])("the short line of the notes %j is plain text", async (notes, line) => {
  renderToday({ prepared: () => json(dayB(notes)) });

  expect(await screen.findByText(`${line}, 58 min`)).toBeVisible();
});

test("a long first line of the notes is cut at a word, to stay within two lines", async () => {
  const notes = "Start light and take your time with every single repetition of the hinge today";
  renderToday({ prepared: () => json(dayB(notes)) });

  expect(
    await screen.findByText("Start light and take your time with every single repetition…, 58 min"),
  ).toBeVisible();
});

// ---- Rows: what a screen reader hears.

test("each row of the table is headed by its exercise", async () => {
  screenWidth(true);
  renderToday();

  expect(await screen.findByRole("rowheader", { name: /Side plank/ })).toBeVisible();
});

test("on the phone today's figure has its word, and the lists stay lists", async () => {
  renderToday();

  const row = (await screen.findByText("Side plank")).closest("li")!;
  expect(row.querySelector(".today-row__figure")).toHaveTextContent("Today 35 s");
  await goalPlate();
  for (const list of [".today-rows", ".today__nearly-list", ".today__won-list"]) {
    expect(document.querySelector(list)).toHaveAttribute("role", "list");
  }
});

test("ahead of its day the phone's figure is one to beat", async () => {
  renderToday({ today: nothingPlanned });

  const row = (await screen.findByText("Side plank")).closest("li")!;
  expect(row.querySelector(".today-row__figure")).toHaveTextContent("To beat it 35 s");
});

test("the plate's room is kept while the figures load", async () => {
  renderToday({ board: () => new Promise(() => {}) });

  const rows = await screen.findByText("Side plank");
  const room = document.querySelector(".today__plate")!;
  expect(room).toBeEmptyDOMElement();
  expect(room).toHaveAttribute("aria-hidden", "true");
  expectInOrder(room as HTMLElement, rows);
});

// ---- Guards on what is shown and asked for.

test("warm-up sets do not count towards today's figure", async () => {
  const workout = dayB();
  const rdl = workout.items.find((i) => i.item_id === "i-rdl")!;
  // Heavier than any working set, so it would win if it were counted.
  rdl.warmups = [{ kg: "100.000", reps: 8 }];
  renderToday({ prepared: () => json(workout) });

  const row = (await screen.findByText("Romanian deadlift", { selector: ".today-row__name" }))
    .closest("li")!;
  expect(row.querySelector(".today-row__figure")).toHaveTextContent("75 × 8");
});

test("last time is its best set, not simply its first", async () => {
  const workout = dayB();
  workout.items.find((i) => i.item_id === "i-rdl")!.last!.sets.reverse();
  renderToday({ prepared: () => json(workout) });

  expect(await screen.findByText("Last time 75 × 7")).toBeVisible();
});

test("a circuit is marked as one, and a section with nothing gives no row", async () => {
  const workout = dayB();
  const sections = workout.session_template.workout.sections!;
  const group = sections[1]!.items![1]!;
  if (group.type !== "group") throw new Error("not the group");
  group.kind = "circuit";
  sections.push({ id: "s-empty", name: "Warm-up", items: [] });
  renderToday({ prepared: () => json(workout) });

  expect(await screen.findByText("Circuit with Lateral raise")).toBeVisible();
  expect(screen.getAllByText("Warm-up")).toHaveLength(1);
});

test("mobility work makes the short line when there is nothing else", async () => {
  const workout = dayB("");
  for (const item of workout.items) item.exercise = { ...item.exercise!, pattern: "mobility" };
  renderToday({ prepared: () => json(workout) });

  expect(await screen.findByText("Move 1, Move 2 and Move 3, 58 min")).toBeVisible();
});

test("the phone shows the five newest plates, and names a deleted lift on the big one", async () => {
  const won = (value: number) => ({
    family: "workouts" as const,
    slug: null,
    name: null,
    value: String(value),
    won_on: "2026-12-07",
  });
  renderToday({
    board: () =>
      json(
        boardAnswer({
          goal: { ...boardAnswer().goal, slug: "face_pull", name: null },
          plates: [100, 75, 50, 25, 10, 5].map(won),
        }),
      ),
  });

  expect(
    await screen.findByRole("img", { name: "Face pull, 80 kg plate, 5 kg to go" }),
  ).toBeVisible();
  expect(screen.getByRole("img", { name: "10 workouts plate, won" })).toBeVisible();
  expect(screen.queryByRole("img", { name: "5 workouts plate, won" })).not.toBeInTheDocument();
});

test("a list of workouts to choose from asks for figures without one", async () => {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  await setMeta("today", {
    date: userDate(Date.now() - 24 * 3_600_000),
    today: todayAnswer(),
    finished: {},
  });
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => {
      throw new TypeError("Failed to fetch");
    },
    [BOARD]: () => json(boardAnswer()),
  });
  renderScreen(<TodayScreen />).queryClient.setQueryData(ME_KEY, fakeMe);

  await screen.findByRole("heading", { name: "Choose a workout" });
  await goalPlate();
  expect(asked(fetchMock)).toEqual(["/api/v1/progress/board"]);
});

test("resuming with nothing offered today, the column is Today", async () => {
  screenWidth(true);
  await cachePrepared(PLAN_ID, "w-c", dayB(), await ask());
  stubFetch({
    "GET /api/v1/today": () => json({ ...nothingPlanned, active_session_id: SESSION_ID }),
    "POST /api/v1/workouts/prepare": () => json(dayB()),
    [BOARD]: () => json(boardAnswer()),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => problem(404, "plan_not_found"),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-c", workout_name: "Day C" }),
  });
  renderScreen(<TodayScreen />).queryClient.setQueryData(ME_KEY, fakeMe);

  expect(await screen.findByRole("columnheader", { name: "Today" })).toBeVisible();
});

// ---- A request paused for lack of signal is not waited for.

const dead = () => {
  throw new TypeError("Failed to fetch");
};

/** The app's retries, and a browser that reports no signal: a failed request waits, paused. */
function renderWithoutSignal(routes: Parameters<typeof stubFetch>[0]) {
  onlineManager.setOnline(false);
  stubFetch({ [`GET /api/v1/plans/${PLAN_ID}`]: dead, ...routes });
  const { queryClient } = renderScreen(<TodayScreen />);
  // As in the app, but without the wait between retries.
  queryClient.setDefaultOptions({ queries: { networkMode: "offlineFirst", retryDelay: 0 } });
  queryClient.setQueryData(ME_KEY, fakeMe);
}

afterEach(() => onlineManager.setOnline(true));

test("a session name that cannot be asked for does not hold back the kept figures", async () => {
  await setMeta("board", { units: "kg", board: boardAnswer(), folds: {} });
  renderWithoutSignal({
    "GET /api/v1/today": () => json(todayAnswer({ active_session_id: SESSION_ID })),
    "POST /api/v1/workouts/prepare": dead,
    [BOARD]: dead,
    [`GET /api/v1/sessions/${SESSION_ID}`]: dead,
  });

  expect(await goalPlate()).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
});

test("without figures kept or signal, no room stays empty for the plate", async () => {
  await cachePrepared(PLAN_ID, "w-b", dayB(), await ask());
  renderWithoutSignal({
    "GET /api/v1/today": () => json(todayAnswer()),
    "POST /api/v1/workouts/prepare": dead,
    [BOARD]: dead,
  });

  expect(await screen.findByText("Side plank")).toBeVisible();
  await waitFor(() => expect(document.querySelector(".today__plate--pending")).toBeNull());
});

// ---- Other day, warm-up with weights, rule lines.

test("a Start from Other day that fails closes the sheet, so that it is seen", async () => {
  const user = userEvent.setup();
  renderToday({
    prepared: () => json(dayB()),
  });
  await screen.findByText("Side plank");
  stubFetch({ "POST /api/v1/workouts/prepare": () => problem(500, "server_error") });
  await user.click(screen.getByRole("button", { name: "Other day" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /^Day C/ }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent("could not be started");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  // And it can be opened again.
  await user.click(screen.getByRole("button", { name: "Other day" }));
  expect(screen.getByRole("dialog")).toBeVisible();
});

test.each([
  [
    "planned",
    (workout: ReturnType<typeof dayB>) => {
      const move = workout.session_template.workout.sections![0]!.items![0]!;
      if (move.type !== "exercise") throw new Error("not a move");
      move.sets[0]!.weight_kg = "20.000";
    },
  ],
  [
    "suggested",
    (workout: ReturnType<typeof dayB>) => {
      const move = workout.items.find((i) => i.item_id === "w1")!;
      move.suggestion = { reason: "increase", sets: [{ kg: "20.000", reps: 8 }] };
    },
  ],
])("a section with a %s weight is listed exercise by exercise", async (_, weigh) => {
  const workout = dayB();
  workout.session_template.workout.sections![0]!.name = "Warm-up and squats";
  weigh(workout);
  renderToday({ prepared: () => json(workout) });

  expect(await screen.findByText("Move 1")).toBeVisible();
  expect(screen.queryByText("6 quick moves")).not.toBeInTheDocument();
});

test.each(["---\n\nHeavy day", "* * *\nHeavy day", "___\n> \nHeavy day"])(
  "rule and empty lines are not the first line of %j",
  async (notes) => {
    renderToday({ prepared: () => json(dayB(notes)) });

    expect(await screen.findByText("Heavy day, 58 min")).toBeVisible();
  },
);
