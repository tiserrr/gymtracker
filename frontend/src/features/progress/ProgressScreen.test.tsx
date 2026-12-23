import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import en from "../../i18n/en.json";
import {
  comparison,
  figures,
  liftOf,
  type Strength,
  strength,
  stubProgress,
  timeView,
} from "../../test/progressServer";
import { fakeMe, json, renderScreen } from "../../test/render";
import { ShowAll } from "./parts";
import { ProgressScreen } from "./ProgressScreen";

function open(url = "/progress", me: unknown = fakeMe) {
  const result = renderScreen(<ProgressScreen />, "/progress", url);
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

const wide = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

const bench = {
  slug: "bench",
  name: "Bench press",
  best: figures(55, 7),
  results: ["first", "better", "same", "better"] as Strength["lifts"][number]["results"],
};
const squat = { slug: "squat", name: "Squat", best: figures(90, 7), results: ["first"] as Strength["lifts"][number]["results"] };

/** A person with enough of everything: a percent, a list of lifts. */
function full(over: Partial<Strength> = {}): Strength {
  return strength({
    line: {
      percent: 19.4,
      lifts: ["squat", "bench", "row", "press"],
      points: [
        { week: "2026-09-28", percent: -2.5 },
        { week: "2026-12-14", percent: 19.4 },
      ],
      sessions_missing: 0,
    },
    improved: [
      { slug: "bench", name: "Bench press", percent: 64.2, first: figures(45, 6), now: figures(55, 7) },
    ],
    lifts: [{ ...squat, results: ["first"] }, bench],
    summary_lift: "squat",
    workouts: 24,
    since: "2026-09-28",
    ...over,
  });
}

const benchDays = liftOf(
  [
    { date: "2026-09-28", kg: 45, reps: 6 },
    { date: "2026-11-30", kg: 52.5, reps: 7 },
    { date: "2026-12-07", kg: 55, reps: 6, record: true, pain: 4 },
  ],
  {
    rep_bests: [
      { reps: 6, kg: "55.000", day: "2026-12-07" },
      { reps: 8, kg: "50.000", day: "2026-11-30" },
    ],
    goal: { slug: "bench", name: "Bench press", family: "weight", next: "60", now: "55", to_go: "5", fraction: 0.66 },
    pace_weeks: 7,
  },
);
const squatDays = liftOf([{ date: "2026-12-14", kg: 90, reps: 7 }], {
  rep_bests: [{ reps: 6, kg: "90.000", day: "2026-12-14" }],
});

const server = (over: Partial<Parameters<typeof stubProgress>[0]> = {}) =>
  stubProgress({
    strength: () => full(),
    lift: (slug) => (slug === "bench" ? benchDays : squatDays),
    compare: () => comparison(),
    time: () => timeView(),
    ...over,
  });

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });

test("defaults to Strength over 12 weeks, also for bad values in the address", async () => {
  const fetchMock = server();
  open("/progress?view=nope&period=2d");
  expect(await headline("19% stronger")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Progress" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Period: 12 weeks" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Strength" })).toHaveAttribute("aria-current", "page");
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain("/api/v1/progress/strength?period=12w");
});

test("switching the view keeps period and lift in the address, and Back returns", async () => {
  const user = userEvent.setup();
  server();
  const { router } = open("/progress?view=strength&period=4w&lift=bench");
  await headline("Bench press, 45 to 55 kg");
  await user.click(screen.getByRole("link", { name: "Compare" }));
  expect(await headline("Compare opens with your second month")).toBeInTheDocument();
  expect(router.state.location.search).toEqual({ view: "compare", period: "4w", lift: "bench" });
  expect(screen.getByRole("link", { name: "Compare" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Strength" })).not.toHaveAttribute("aria-current");
  router.history.back();
  await headline("Bench press, 45 to 55 kg");
});

test("the period is chosen from a menu", async () => {
  const user = userEvent.setup();
  server();
  const { router } = open();
  await headline("19% stronger");
  await user.click(screen.getByRole("button", { name: "Period: 12 weeks" }));
  await user.click(screen.getByRole("menuitemradio", { name: "A year" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "strength", period: "1y" }));
});

test("on the phone the lift row opens the list as a sheet, from the fourth workout on", async () => {
  const user = userEvent.setup();
  server();
  const { router } = open();
  await user.click(await screen.findByRole("button", { name: "All lifts" }));
  const sheet = screen.getByRole("dialog", { name: "Choose a lift" });
  expect(within(sheet).getByRole("link", { name: /^All lifts/ })).toHaveAttribute("aria-current", "page");
  await user.click(within(sheet).getByRole("link", { name: /^Bench press/ }));
  await headline("Bench press, 45 to 55 kg");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ view: "strength", period: "12w", lift: "bench" });
  expect(screen.getByRole("button", { name: "Bench press" })).toBeInTheDocument();
});

test("three workouts have no lift row", async () => {
  server({ strength: () => full({ workouts: 3 }) });
  open();
  await headline("19% stronger");
  expect(screen.queryByRole("button", { name: "All lifts" })).not.toBeInTheDocument();
});

test("on a computer the lifts stand beside the view, with six bars said in words", async () => {
  wide();
  server();
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  const list = screen.getByRole("navigation", { name: "Lifts" });
  const row = within(list).getByRole("link", { name: /^Bench press/ });
  expect(row).toHaveAttribute("aria-current", "page");
  expect(row).toHaveTextContent("55 kg × 7");
  expect(row).toHaveTextContent("Better than the time before: 2 of the last 4");
  expect(row.querySelectorAll(".result-bars i")).toHaveLength(4);
  expect(within(list).getByRole("link", { name: /^Squat/ }).querySelector(".result-bars")).toBeNull();
  expect(within(list).getByRole("link", { name: /^All lifts/ })).not.toHaveAttribute("aria-current");
  expect(within(list).getByText("Tall bar: better than the time before")).toBeInTheDocument();
});

test("the views without a list have none", async () => {
  wide();
  server();
  open("/progress?view=time");
  expect(await headline("Time opens after three workouts")).toBeInTheDocument();
  expect(screen.queryByRole("navigation", { name: "Lifts" })).not.toBeInTheDocument();
});

test.each([
  [19.4, "19% stronger"],
  [-3.2, "3% down"],
  [0, "Level"],
  [-0.4, "Level"],
])("a change of %s percent reads %s", async (percent, words) => {
  server({ strength: () => full({ line: { ...full().line, percent } }) });
  open();
  expect(await headline(words)).toBeInTheDocument();
});

test("All lifts: the line, most improved, rep counts and sessions of the summary lift", async () => {
  server();
  open();
  await headline("19% stronger");
  expect(screen.getByText("Average of your four most-trained lifts since 28 Sep")).toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/Week of 14 December: 19%/);
  expect(screen.getByRole("heading", { level: 3, name: "Most improved" })).toBeInTheDocument();
  expect(screen.getByText("From your first session to your latest")).toBeInTheDocument();
  expect(screen.getByText("+64%")).toBeInTheDocument();
  expect(await screen.findByRole("table", { name: "Best weight for each rep count" })).toHaveTextContent("6 or more90 kg");
  expect(screen.getByRole("table", { name: "Recent sessions" })).toHaveTextContent("14 Dec90 × 7111 kgFirst time");
  expect(screen.getAllByText("Squat")).not.toHaveLength(0);
});

test("one main lift is said as one", async () => {
  server({ strength: () => full({ line: { ...full().line, lifts: ["squat"] } }) });
  open();
  expect(await screen.findByText("Your most-trained lift since 28 Sep")).toBeInTheDocument();
});

const early = (over: Partial<Strength> = {}) =>
  strength({
    line: { percent: null, lifts: ["squat"], points: [], sessions_missing: 3 },
    first_latest: [
      { slug: "squat", name: "Squat", first: figures(75, 6), now: figures(77.5, 6), sessions: 3, result: "better" },
      { slug: "pulldown", name: "Lat pulldown", first: figures(40, 6), now: figures(40, 7), sessions: 2, result: "better" },
      { slug: "pushup", name: "Push-up", first: figures(null, 12), now: figures(null, 10), sessions: 2, result: "less" },
      { slug: "bench", name: "Bench press", first: figures(45, 6), now: figures(42.5, 6), sessions: 2, result: "less" },
      { slug: "plank", name: "Plank", first: figures(null, null, { seconds: 40 }), now: figures(null, null, { seconds: 40 }), sessions: 2, result: "same" },
      { slug: "once", name: "Face pull", first: figures(10, 12), now: figures(10, 12), sessions: 1, result: "first" },
    ],
    lifts: [{ ...squat, results: ["first", "better", "better"] }],
    workouts: 3,
    since: "2026-12-07",
    ...over,
  });
// Only their number counts here.
const stacks = (count: number) => () => ({ stacks: Array(count).fill({}) as never });

test("not enough for a percent: first against now, and how many sessions are missing", async () => {
  wide();
  server({ strength: () => early(), wall: stacks(3) });
  open();
  expect(await headline("Since your first workout")).toBeInTheDocument();
  expect(
    screen.getByText("The strength line starts once your main lifts have six sessions each. 3 sessions still needed."),
  ).toBeInTheDocument();
  const table = screen.getByRole("table", { name: "First and now" });
  const rows = within(table).getAllByRole("row").map((row) => row.textContent);
  expect(rows).toEqual([
    "LiftFirstNowChange",
    "Squat75 kg × 677.5 kg × 6+2.5 kg",
    "Lat pulldown40 kg × 640 kg × 7+1 rep",
    "Push-up12 reps10 reps−2 reps",
    "Bench press45 kg × 642.5 kg × 6−2.5 kg",
    "Plank40 s40 sSame",
  ]);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/NaN|\b0 kg/);
});

test("older workouts than the period holds: since a date", async () => {
  server({ strength: () => early(), wall: stacks(2) });
  open();
  expect(await headline("Since 7 Dec")).toBeInTheDocument();
});

test("the phone leaves out the unit, the headings and the change", async () => {
  server({ strength: () => early(), wall: stacks(3) });
  open();
  await headline("Since your first workout");
  const rows = within(screen.getByRole("table", { name: "First and now" })).getAllByRole("row");
  expect(rows[1]!.textContent).toBe("Squat75 × 677.5 × 6");
});

test("all time always starts at the first workout, in pounds too", async () => {
  wide();
  server({ strength: () => early() });
  open("/progress?period=all", { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } });
  await headline("Since your first workout");
  expect(screen.getByRole("table", { name: "First and now" })).toHaveTextContent("165.3 lb × 6170.9 lb × 6+5.6 lb");
});

test("without a weighted lift the sentence does not promise a line", async () => {
  server({ strength: () => early({ line: { percent: null, lifts: [], points: [], sessions_missing: 6 } }), wall: stacks(3) });
  open();
  expect(
    await screen.findByText("The strength line is for lifts with weight, so yours are compared here."),
  ).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("still needed");
});

test("one workout: these are your numbers to beat", async () => {
  server({
    strength: () =>
      early({
        first_latest: [{ slug: "squat", name: "Squat", first: figures(75, 6), now: figures(75, 6), sessions: 1, result: "first" }],
        lifts: [{ ...squat, best: figures(75, 6) }],
        workouts: 1,
      }),
  });
  open();
  expect(await headline("These are your numbers to beat")).toBeInTheDocument();
  expect(screen.getByText("Repeat a lift and you will see here what changed.")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Numbers to beat" })).toHaveTextContent("LiftBest setSquat75 kg × 6");
});

test("no workout at all: one sentence and the way to Today", async () => {
  server({ strength: () => strength() });
  open();
  expect(await screen.findByRole("heading", { name: "Your strength shows here after your first workout." })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Today" })).toHaveAttribute("href", "/");
});

test.each([
  ["4w", "No workouts in these 4 weeks"],
  ["12w", "No workouts in these 12 weeks"],
  ["1y", "No workouts this year"],
])("no workout in the period %s offers all of them", async (period, words) => {
  const user = userEvent.setup();
  server({ strength: (asked) => (asked === "all" ? full() : strength({ workouts: 9 })) });
  const { router } = open(`/progress?period=${period}`);
  expect(await screen.findByRole("heading", { name: words })).toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "Show all" }));
  await headline("19% stronger");
  expect(router.state.location.search).toEqual({ view: "strength", period: "all" });
});

test("a lift: range, sessions, bests, next plate, rep bests and recent sessions", async () => {
  server();
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  expect(screen.getByText("Since 28 Sep. 3 sessions, 1 personal best.")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Est. max" })).toBeChecked();
  expect(screen.getByRole("img", { name: /^Bench press: Estimated max\./ })).toHaveAccessibleName(/66 kg/);
  expect(screen.getByRole("heading", { level: 3, name: "Next plate" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Bench press, 60 kg plate, 5 kg to go" })).toBeInTheDocument();
  expect(screen.getByText("5 kg to the 60")).toBeInTheDocument();
  expect(screen.getByText("About 7 weeks at your recent pace. An estimate.")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Best weight for each rep count" })).toHaveTextContent("8 or more50 kg");
  const recent = screen.getByRole("table", { name: "Recent sessions" });
  const rows = within(recent).getAllByRole("row").map((row) => row.textContent);
  expect(rows[0]).toBe("DateBest setEst. maxAgainst last time");
  expect(rows[1]).toBe("7 Dec55 × 666 kgPersonal best");
  expect(rows[2]).toBe("30 Nov52.5 × 764.8 kgBetter");
  expect(rows[3]).toBe("28 Sep45 × 654 kgFirst time");
});

test("pain is a column only with health consent", async () => {
  server();
  open("/progress?lift=bench", { ...fakeMe, health_consent: true });
  await headline("Bench press, 45 to 55 kg");
  const rows = within(screen.getByRole("table", { name: "Recent sessions" })).getAllByRole("row");
  expect(rows[0]).toHaveTextContent("Pain");
  expect(rows[1]).toHaveTextContent("4 of 10");
  expect(rows[2]).not.toHaveTextContent("of 10");
});

test("the switch changes the chart", async () => {
  const user = userEvent.setup();
  server();
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  await user.click(screen.getByRole("radio", { name: "Heaviest" }));
  const heaviest = screen.getByRole("img", { name: /^Bench press: Heaviest set\./ });
  expect(heaviest).toHaveAccessibleName(/55 kg/);
  expect(heaviest.querySelectorAll(".record")).toHaveLength(1);
  await user.click(screen.getByRole("radio", { name: "Total" }));
  expect(screen.getByRole("img", { name: /^Bench press: Total lifted\./ }).querySelectorAll(".record")).toHaveLength(0);
});

test("a held lift and one without pace: no next plate, or no estimate", async () => {
  server({ lift: () => ({ ...benchDays, goal: null, pace_weeks: null, held: "pain" }) });
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  expect(screen.queryByRole("heading", { name: "Next plate" })).not.toBeInTheDocument();
});

test("a next plate without a pace says nothing about weeks", async () => {
  server({ lift: () => ({ ...benchDays, pace_weeks: null }) });
  open("/progress?lift=bench");
  expect(await screen.findByText("5 kg to the 60")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("your recent pace");
});

test("the same weight first and last is said once", async () => {
  server({ lift: () => liftOf([{ date: "2026-12-07", kg: 55, reps: 6 }]) });
  open("/progress?lift=bench");
  expect(await headline("Bench press, 55 kg")).toBeInTheDocument();
  expect(screen.getByText("Since 7 Dec. 1 session.")).toBeInTheDocument();
});

test("a lift without weight shows reps, no switch and no 0 kg", async () => {
  server({
    lift: () =>
      liftOf(
        [
          { date: "2026-10-05", kg: null, reps: 12 },
          { date: "2026-12-07", kg: null, reps: 15, record: true },
        ],
        { measure: "reps" },
      ),
  });
  open("/progress?lift=pushup");
  expect(await headline("Bench press, 12 to 15 reps")).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/Most reps.*15 reps/);
  expect(screen.getByRole("img").querySelectorAll(".record")).toHaveLength(1);
  expect(screen.getByRole("table", { name: "Recent sessions" })).toHaveTextContent("7 Dec15 repsPersonal best");
  expect(document.body).not.toHaveTextContent(/\b0 kg|Est\. max/);
});

test("a timed lift shows seconds", async () => {
  server({
    lift: () =>
      liftOf(
        [
          { date: "2026-10-05", kg: null, reps: null, seconds: 40 },
          { date: "2026-12-07", kg: null, reps: null, seconds: 60 },
        ],
        { measure: "time" },
      ),
  });
  open("/progress?lift=plank");
  expect(await headline("Bench press, 40 to 60 s")).toBeInTheDocument();
});

const sided = (date: string, left: number, right: number, record = false) => [
  { date, kg: left, reps: 10, side: "left" as const, record },
  { date, kg: right, reps: 10, side: "right" as const },
];

const recentRows = () =>
  within(screen.getByRole("table", { name: "Recent sessions" }))
    .getAllByRole("row")
    .map((row) => row.textContent);

test("a one-sided lift draws the figures of the weaker side, as the server says them, and lists both", async () => {
  server({
    lift: () =>
      liftOf([...sided("2026-11-30", 20, 22), ...sided("2026-12-07", 24, 22)], {}, {
        "2026-11-30": { heaviest_kg: "20", e1rm_kg: "26.7" },
        "2026-12-07": { heaviest_kg: "22", e1rm_kg: "29.3" },
      }),
  });
  open("/progress?lift=bench");
  expect(await headline("Bench press, 20 to 22 kg")).toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/29\.3 kg/);
  expect(recentRows()[1]).toBe("7 DecLeft 24 × 10Right 22 × 1029.3 kgBetter");
});

test("a brass point only where the server says the lift's best was reached", async () => {
  server({
    lift: () =>
      liftOf([...sided("2026-11-30", 25, 20), ...sided("2026-12-07", 20, 25, true)], {}, {
        "2026-11-30": { heaviest_kg: "20", e1rm_kg: "26.7" },
        "2026-12-07": { heaviest_kg: "20", e1rm_kg: "26.7", best: false },
      }),
  });
  open("/progress?lift=bench");
  await headline("Bench press, 20 kg");
  expect(screen.getByRole("img").querySelectorAll(".record")).toHaveLength(0);
  expect(recentRows()[1]).toMatch(/Personal best$/);
});

test("a lift trained on one side only has no estimate or heaviest, and its total", async () => {
  const none = { heaviest_kg: null, e1rm_kg: null };
  server({
    lift: () =>
      liftOf(
        [
          { date: "2026-11-30", kg: 20, reps: 10, side: "left" },
          { date: "2026-12-07", kg: 22, reps: 10, side: "left" },
        ],
        {},
        { "2026-11-30": none, "2026-12-07": none },
      ),
  });
  open("/progress?lift=bench");
  await headline("Bench press");
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/Total lifted.*220 kg/);
  expect(recentRows()[1]).toBe("7 DecLeft 22 × 10Better");
  expect(screen.queryByRole("columnheader", { name: "Est. max" })).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("No sessions yet");
});

test("weight without reps is measured by what was logged, not by a max it never has", async () => {
  server({
    lift: () =>
      liftOf(
        [
          { date: "2026-10-05", kg: 10, reps: null, seconds: 40 },
          { date: "2026-12-07", kg: 12, reps: null, seconds: 45 },
        ],
        { measure: "time" },
      ),
  });
  open("/progress?lift=plank");
  expect(await headline("Bench press, 40 to 45 s")).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/Best time/);
  expect(document.body).not.toHaveTextContent("Est. max");
});

test("a one-sided lift without weight shows the session's best, as records count it", async () => {
  server({
    lift: () =>
      liftOf(
        [
          { date: "2026-10-05", kg: null, reps: 8, side: "left" },
          { date: "2026-10-05", kg: null, reps: 10, side: "right" },
          { date: "2026-12-07", kg: null, reps: 14, side: "left" },
        ],
        { measure: "reps" },
      ),
  });
  open("/progress?lift=bench");
  expect(await headline("Bench press, 10 to 14 reps")).toBeInTheDocument();
});

test("the headline's comma is the catalogue's, so a language can order it its own way", () => {
  expect(en.progress.lift_headline).toBe("{{name}}, {{range}}");
});

test("the figures of a range are kept together", async () => {
  server();
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  expect(screen.getByText("45 to 55 kg")).toHaveClass("progress-lead__figures");
});

test("a lift not trained in the period says so and offers all of them", async () => {
  const user = userEvent.setup();
  server({ lift: (_, period) => (period === "all" ? benchDays : liftOf([])) });
  const { router } = open("/progress?period=4w&lift=bench");
  expect(await screen.findByRole("heading", { name: "No Bench press in these 4 weeks" })).toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "Show all" }));
  await headline("Bench press, 45 to 55 kg");
  expect(router.state.location.search).toEqual({ view: "strength", period: "all", lift: "bench" });
});

test("a lift never trained says so, without Show all", async () => {
  server({ lift: () => liftOf([]) });
  open("/progress?period=4w&lift=bench");
  expect(await screen.findByRole("heading", { name: "No sessions of Bench press yet" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Show all" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "All lifts" })).toBeInTheDocument();
});

test("a lift that does not exist is said not found", async () => {
  server({ lift: () => json({ error: { code: "exercise_not_found" } }, 404) });
  open("/progress?lift=nothing");
  expect(await screen.findByRole("heading", { name: "This lift was not found" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "All lifts" })).toHaveAttribute("href", expect.stringContaining("/progress"));
});

test("loading says so only after a moment", async () => {
  stubProgress({ strength: () => new Promise<never>(() => {}) as never });
  open();
  expect(await screen.findByRole("status")).toHaveTextContent("");
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Loading"), { timeout: 2000 });
});

test("a failed view offers to try again and keeps the frame", async () => {
  const user = userEvent.setup();
  let failing = true;
  server({ strength: () => (failing ? json({ error: { code: "internal" } }, 500) : full()) });
  open();
  expect(await screen.findByText("Could not reach GymTracker. Check your connection and try again.")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Progress" })).toBeInTheDocument();
  failing = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await headline("19% stronger");
});

test("offline with nothing kept, the whole screen says so", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
  open();
  expect(await screen.findByRole("heading", { level: 1, name: "Could not reach GymTracker" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Wall" })).not.toBeInTheDocument();
});

test("the old view stays while another period loads", async () => {
  const user = userEvent.setup();
  server({ strength: (period) => (period === "12w" ? full() : (new Promise<never>(() => {}) as never)) });
  open();
  await headline("19% stronger");
  await user.click(screen.getByRole("button", { name: "Period: 12 weeks" }));
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  expect(await screen.findByRole("button", { name: "Period: 4 weeks" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: "19% stronger" })).toBeInTheDocument();
});

test("a period still on its way elsewhere does not say the workouts start at the first", async () => {
  const user = userEvent.setup();
  server({
    strength: () => early(),
    wall: ((period: string) => (period === "1y" ? { stacks: Array(3).fill({}) } : new Promise(() => {}))) as never,
  });
  open("/progress?period=1y");
  await headline("Since your first workout");
  await user.click(screen.getByRole("button", { name: "Period: A year" }));
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  expect(await headline("Since 7 Dec")).toBeInTheDocument();
});

const failed = () => json({ error: { code: "internal" } }, 500);

test("with Strength failed a chosen lift keeps the way back to all of them", async () => {
  const user = userEvent.setup();
  server({ strength: failed });
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  await user.click(screen.getByRole("button", { name: "Bench press" }));
  expect(within(screen.getByRole("dialog")).getByRole("link", { name: "All lifts" })).toBeInTheDocument();
});

test("on a computer too", async () => {
  wide();
  server({ strength: failed });
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  const list = await screen.findByRole("navigation", { name: "Lifts" });
  expect(within(list).getByRole("link", { name: "All lifts" })).toBeInTheDocument();
});

test("a change under zero is written with a real minus, also in the chart", async () => {
  server({
    strength: () =>
      full({ line: { ...full().line, percent: -3, points: [{ week: "2026-12-14", percent: -3 }] } }),
  });
  open();
  await headline("3% down");
  expect(screen.getByRole("img")).toHaveAccessibleName(/\u22123%/);
});

test("Show all stays on the view it is on", async () => {
  renderScreen(<ShowAll />, "/progress", "/progress?view=wall&period=4w");
  expect(await screen.findByRole("link", { name: "Show all" })).toHaveAttribute(
    "href",
    "/progress?view=wall&period=all",
  );
});

test("a dropped request for a lift is asked again, a missing lift is not", async () => {
  let asked = 0;
  server({ lift: () => (asked++ === 0 ? failed() : benchDays) });
  open("/progress?lift=bench");
  expect(
    await screen.findByRole("heading", { level: 2, name: "Bench press, 45 to 55 kg" }, { timeout: 4000 }),
  ).toBeInTheDocument();
  expect(asked).toBe(2);
});

test("a lift that does not exist is asked for once", async () => {
  let asked = 0;
  server({ lift: () => (asked++, json({ error: { code: "exercise_not_found" } }, 404)) });
  open("/progress?lift=nothing");
  await screen.findByRole("heading", { name: "This lift was not found" });
  expect(asked).toBe(1);
});

test("withdrawing consent takes the pain out of what was cached", async () => {
  const consented = { ...fakeMe, health_consent: true };
  server();
  const { queryClient } = open("/progress?lift=bench", consented);
  await headline("Bench press, 45 to 55 kg");
  expect(recentRows()[0]).toContain("Pain");
  queryClient.setQueryData(ME_KEY, fakeMe);
  await waitFor(() => expect(recentRows()[0]).not.toContain("Pain"));
});

test("one lift's figures never stand under another's name", async () => {
  const user = userEvent.setup();
  wide();
  server({ lift: (slug) => (slug === "bench" ? benchDays : (new Promise<never>(() => {}) as never)) });
  open("/progress?lift=bench");
  await headline("Bench press, 45 to 55 kg");
  await user.click(screen.getByRole("link", { name: /^Squat/ }));
  await waitFor(() => expect(screen.queryByText("45 to 55 kg")).not.toBeInTheDocument());
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

test("a lift that cannot be reached says so under the list", async () => {
  wide();
  stubProgress({
    strength: () => full(),
    lift: () => Promise.reject(new TypeError("offline")) as never,
  });
  open("/progress?lift=bench");
  expect(
    // After the three retries of a dropped request: 1 s, 2 s and 4 s apart.
    await screen.findByRole("heading", { name: "Could not reach GymTracker" }, { timeout: 9000 }),
  ).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Lifts" })).toBeInTheDocument();
}, 15_000);
