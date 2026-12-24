import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { comparison, type CompareAnswer, figures, stubProgress, strength } from "../../test/progressServer";
import { fakeMe, renderScreen } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const YEAR = new Date().getFullYear();
const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };

function open(url = "/progress?view=compare", me: unknown = fakeMe) {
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

const range = (first: string, last: string) => ({ first, last });
const totals = (workouts: number, sets: number, volume: number, bests: number) => ({
  workouts,
  sets,
  volume_kg: volume.toFixed(3),
  personal_bests: bests,
});
const change = (
  slug: string,
  name: string | null,
  before: ReturnType<typeof figures>,
  now: ReturnType<typeof figures>,
  result: CompareAnswer["lifts"][number]["result"],
) => ({ slug, name, before, now, result });

const lifts = [
  change("press", "Shoulder press", figures(14, null), figures(16, null), "better"),
  change("leg_press", null, figures(120, null), figures(120, null), "same"),
  change("row", "Cable row", figures(42.5, null), figures(40, null), "less"),
];

const full = comparison({
  now: range(`${YEAR}-12-01`, `${YEAR}-12-16`),
  before: range(`${YEAR}-11-01`, `${YEAR}-11-16`),
  totals_now: totals(6, 132, 33_700, 7),
  totals_before: totals(6, 140, 31_900, 9),
  lifts,
  went_up: 1,
  ready: true,
  since: `${YEAR}-09-28`,
});

const server = (answer: (span: string) => CompareAnswer = () => full) =>
  stubProgress({ strength: () => strength(), compare: answer });

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });
const figure = (label: string) => screen.getByText(label, { selector: ".compare-four__label" }).parentElement!;

test("says how many lifts went up, over which days", async () => {
  server();
  open();
  expect(await headline("1 of 3 lifts went up")).toBeInTheDocument();
  expect(screen.getByText("1 to 16 December against 1 to 16 November")).toBeInTheDocument();
});

test("four numbers, each with the month before and the difference", async () => {
  server();
  open();
  await headline("1 of 3 lifts went up");
  expect(figure("Workouts")).toHaveTextContent("6November 6, the same");
  expect(figure("Sets")).toHaveTextContent("132November 140, 8 fewer now");
  expect(figure("Tonnes")).toHaveTextContent("33.7November 31.9, 1.8 more now");
  expect(figure("Personal bests")).toHaveTextContent("7November 9, 2 fewer now");
});

test("pounds say tons", async () => {
  server();
  open(undefined, lb);
  await headline("1 of 3 lifts went up");
  expect(figure("Tons")).toHaveTextContent("37.1November 35.2, 1.9 more now");
});

test("in pounds the table has pounds, and the tiles add up in them", async () => {
  wide();
  server();
  open(undefined, lb);
  const table = await screen.findByRole("table", { name: "Heaviest set of each lift" });
  expect(within(table).getAllByRole("row")[1]!.textContent).toBe("Shoulder press30.9 lb35.3 lb+4.4 lb");
  expect(figure("Tons")).toHaveTextContent("37.1November 35.2, 1.9 more now");
});

test("what reads as the same weight in pounds is counted, said and drawn as the same", async () => {
  wide();
  // 100 kg, then 220.5 lb: 17 g more. The server compares them as they are shown.
  const heavier = figures(100.017, null);
  server(() => ({
    ...full,
    lifts: [lifts[0]!, change("squat", "Squat", figures(100, null), heavier, "same")],
  }));
  open(undefined, lb);
  await headline("1 of 2 lifts went up");
  const [, , squat] = within(screen.getByRole("table", { name: "Heaviest set of each lift" })).getAllByRole("row");
  expect(squat!.textContent).toBe("Squat220.5 lb220.5 lbSame");
  const [before, now] = [...squat!.querySelectorAll("circle")].map((dot) => dot.getAttribute("cx"));
  expect(before).toBe(now);
});

test("in pounds the phone's row runs from pounds to pounds", async () => {
  server();
  open(undefined, lb);
  const list = await screen.findByRole("list", { name: "Heaviest set of each lift" });
  expect(within(list).getAllByRole("listitem")[0]!.textContent).toBe("Shoulder press30.9 to 35.3 lb+4.4 lb");
});

test("on a phone a row per lift: from, to and the change", async () => {
  server();
  open();
  await headline("1 of 3 lifts went up");
  const rows = within(screen.getByRole("list", { name: "Heaviest set of each lift" })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "Shoulder press14 to 16 kg+2 kg",
    "Leg press120 kgSame",
    "Cable row42.5 to 40 kg\u22122.5 kg",
  ]);
});

test("on a computer a table with the months and a line that says nothing", async () => {
  wide();
  server();
  open();
  const table = await screen.findByRole("table", { name: "Heaviest set of each lift" });
  expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Lift",
    "Change as a line",
    "November",
    "December",
    "Change",
  ]);
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows[0]!.textContent).toBe("Shoulder press14 kg16 kg+2 kg");
  expect(rows[2]!.textContent).toBe("Cable row42.5 kg40 kg\u22122.5 kg");
  expect(rows[0]!.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  // One scale for all rows, now at its right end; what was less now lies beyond it.
  const at = (row: Element) => [...row.querySelectorAll("circle")].map((dot) => Number(dot.getAttribute("cx")));
  const [first, , third] = rows.map(at);
  expect(first![0]).toBeLessThan(first![1]!);
  expect(third![0]).toBeGreaterThan(third![1]!);
  expect(third![1]).toBe(first![1]);
});

test("a lift without weight goes by its reps, and the title does not say heaviest", async () => {
  server(() => ({ ...full, lifts: [change("pull_up", "Pull-up", figures(null, 8), figures(null, 10), "better")] }));
  open();
  const list = await screen.findByRole("list", { name: "Best set of each lift" });
  expect(list).toHaveTextContent("Pull-up8 to 10 reps+2 reps");
});

test("other spans call the earlier side Before", async () => {
  wide();
  const asked = server((span) =>
    span === "month"
      ? full
      : { ...full, now: range(`${YEAR}-11-19`, `${YEAR}-12-16`), before: range(`${YEAR}-10-22`, `${YEAR}-11-18`) },
  );
  const user = userEvent.setup();
  const { router } = open("/progress?view=compare&period=4w");
  await headline("1 of 3 lifts went up");
  await user.click(screen.getByRole("button", { name: "Period: This month" }));
  expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
    "This month",
    "4 weeks",
    "12 weeks",
    "A year",
  ]);
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  expect(await screen.findByText("19 November to 16 December against 22 October to 18 November")).toBeInTheDocument();
  expect(figure("Workouts")).toHaveTextContent("6Before 6, the same");
  const table = screen.getByRole("table", { name: "Heaviest set of each lift" });
  expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent).slice(2, 4)).toEqual([
    "Before",
    "Now",
  ]);
  expect(router.state.location.search).toEqual({ view: "compare", period: "4w", span: "4w" });
  expect(asked.mock.calls.map(([url]) => String(url))).toContain("/api/v1/progress/compare?span=4w");
  // Kept when the view changes.
  await user.click(screen.getByRole("link", { name: "Strength" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "strength", period: "4w", span: "4w" }));
});

test("a span that is none falls back to this month", async () => {
  const asked = server();
  open("/progress?view=compare&span=week");
  await headline("1 of 3 lifts went up");
  expect(asked.mock.calls.map(([url]) => String(url))).toContain("/api/v1/progress/compare?span=month");
});

test.each([
  [range(`${YEAR}-12-01`, `${YEAR}-12-01`), range(`${YEAR}-11-01`, `${YEAR}-11-01`), "1 December against 1 November"],
  [
    range(`${YEAR - 1}-01-01`, `${YEAR - 1}-01-16`),
    range(`${YEAR - 2}-12-01`, `${YEAR - 2}-12-16`),
    `1 to 16 January ${YEAR - 1} against 1 to 16 December ${YEAR - 2}`,
  ],
  [
    range(`${YEAR - 1}-12-20`, `${YEAR}-01-16`),
    range(`${YEAR - 1}-11-22`, `${YEAR - 1}-12-19`),
    `20 December ${YEAR - 1} to 16 January ${YEAR} against 22 November to 19 December ${YEAR - 1}`,
  ],
])("says the days %#", async (now, before, words) => {
  server(() => ({ ...full, now, before }));
  open();
  expect(await screen.findByText(words)).toBeInTheDocument();
});

test("no lift in both: the numbers and no list", async () => {
  server(() => ({ ...full, lifts: [], went_up: 0 }));
  open();
  expect(await headline("No lift to compare yet")).toBeInTheDocument();
  expect(screen.getByText("1 to 16 December against 1 to 16 November")).toBeInTheDocument();
  expect(figure("Workouts")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
});

test.each([null, `${YEAR}-12-02`])("a new account (first workout %s) waits for a second month", async (since) => {
  server(() => ({ ...full, ready: false, since }));
  open();
  expect(await headline("Compare opens with your second month")).toBeInTheDocument();
  expect(screen.getByText("Train in two different months and they appear here side by side.")).toBeInTheDocument();
});

const none = totals(0, 0, 0, 0);
test.each([
  [{ totals_before: none }, "No workouts from 1 to 16 November."],
  [{ totals_now: none }, "No workouts from 1 to 16 December."],
  [{ totals_now: none, totals_before: none }, "No workouts in either."],
  [{ totals_before: none, before: range(`${YEAR}-11-01`, `${YEAR}-11-01`) }, "No workouts on 1 November."],
])("after a pause it names what is empty %#", async (over, words) => {
  server(() => ({ ...full, ...over, ready: false }));
  open();
  expect(await headline("Nothing to compare")).toBeInTheDocument();
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Period: This month" })).toBeInTheDocument();
});
