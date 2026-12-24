import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { DELETED_KEY, PROGRESS_KEY } from "../../api/progress";
import { strength, stubProgress, type TimeAnswer, timeView } from "../../test/progressServer";
import { fakeMe, json, onItsWay, renderScreen } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const YEAR = new Date().getFullYear();

function open(url = "/progress?view=time", me: unknown = fakeMe) {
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

const workout = (n: number, name = "Day A", minutes = 65, plan: number | null = 62) => ({
  session_id: `t-${n}`,
  day: `${YEAR}-10-${String((n % 28) + 1).padStart(2, "0")}`,
  workout_name: name,
  actual_s: minutes * 60,
  predicted_s: plan === null ? null : plan * 60,
});

const usual = [
  { workout_name: "Day A", session_id: "like-a", predicted_s: 3720, actual_s: 3900, count: 2 },
  { workout_name: "Day B", session_id: "like-b", predicted_s: null, actual_s: 3540, count: 1 },
];
const dayC = { ...usual[1]!, workout_name: "Day C", session_id: "like-c" };

const full = timeView({
  workouts: [workout(1), workout(2, "Day B", 59, null), workout(3, "Day A", 68)],
  within: 1,
  predicted: 2,
  usual,
  gaps: [{ slug: "barbell_squat", name: null, seconds: 200 }],
  sections: [
    { name: "Main lifts", seconds: 1860 },
    { name: null, seconds: 20 },
  ],
  total: 32,
});

const server = (answer: (period: string, like: string | null) => TimeAnswer = () => full) =>
  stubProgress({ strength: () => strength(), time: answer });

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });
const section = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("section")!;
const rows = (name: string) =>
  within(section(name))
    .getAllByRole("row")
    .map((row) => row.textContent);
const columns = () => document.querySelectorAll(".chart__column");

test("says how many workouts kept to the plan", async () => {
  server();
  open();
  expect(await headline("1 of 2 within 5 minutes of the plan")).toBeInTheDocument();
  expect(screen.getByText("Each column is one workout. The line across it is the plan.")).toBeInTheDocument();
  expect(columns()).toHaveLength(3);
  expect(document.querySelectorAll(".chart__target")).toHaveLength(2);
  expect([...document.querySelectorAll(".chart__tick")].map((tick) => tick.textContent)).toEqual(["0", "30", "60"]);
  expect([...document.querySelectorAll(".chart__date")].map((label) => label.textContent)).toEqual(["A", "B", "A"]);
});

test("the table names each workout with its day", async () => {
  const user = userEvent.setup();
  server();
  open();
  await user.click(await screen.findByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Workout length against the plan" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual([
    "WorkoutMinutesPlan",
    "Day A, 2 October6562",
    "Day B, 3 October59",
    "Day A, 4 October6862",
  ]);
});

test("usual length, the time between sets and where the minutes go", async () => {
  server();
  open();
  await headline("1 of 2 within 5 minutes of the plan");
  expect(rows("Usual length")).toEqual(["WorkoutPlanReal", "Day A62 min65 min", "Day B59 min"]);
  expect(rows("From one set to the next")).toEqual(["LiftUsual", "Barbell squat3:20"]);
  expect(rows("Where the minutes go")).toEqual(["Main lifts31 min", "Other setsunder 1 min"]);
});

test("without any plan: the usual length, and no Plan column", async () => {
  server(() => ({
    ...full,
    workouts: [workout(1, "Day B", 59, null)],
    within: 0,
    predicted: 0,
    usual: [usual[1]!],
    gaps: [],
    sections: [{ name: null, seconds: 600 }],
  }));
  open();
  expect(await headline("Day B usually takes 59 min")).toBeInTheDocument();
  expect(screen.getByText("Each column is one workout.")).toBeInTheDocument();
  expect(rows("Usual length")).toEqual(["WorkoutReal", "Day B59 min"]);
  // A section with nothing to say is left out with its heading.
  expect(screen.queryByRole("heading", { name: "From one set to the next" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Where the minutes go" })).not.toBeInTheDocument();
});

test("the phone draws the newest 12 and says so; a computer 60", async () => {
  const many = Array.from({ length: 70 }, (_, n) => workout(n));
  server(() => ({ ...full, workouts: many }));
  open();
  expect(await screen.findByText("The newest 12 of 70 workouts.")).toBeInTheDocument();
  expect(columns()).toHaveLength(12);
});

test("a computer draws the newest 60", async () => {
  wide();
  server(() => ({ ...full, workouts: Array.from({ length: 70 }, (_, n) => workout(n)) }));
  open();
  expect(await screen.findByText("The newest 60 of 70 workouts.")).toBeInTheDocument();
  expect(columns()).toHaveLength(60);
});

test("a computer filters by workout; the usual lengths stay", async () => {
  wide();
  const user = userEvent.setup();
  const asked = server((_, like) =>
    like === "like-b"
      ? { ...full, workouts: [workout(2, "Day B", 59, null)], within: 0, predicted: 0 }
      : full,
  );
  open();
  const filter = await screen.findByRole("radiogroup", { name: "Workout" });
  expect(within(filter).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["All", "Day A", "Day B"]);
  await user.click(within(filter).getByRole("radio", { name: "Day B" }));
  expect(await headline("Day B usually takes 59 min")).toBeInTheDocument();
  expect(columns()).toHaveLength(1);
  expect(rows("Usual length")).toHaveLength(3);
  // By the id of one of them: a name is free text, and addresses are logged.
  expect(asked.mock.calls.map(([url]) => String(url))).toEqual(
    expect.arrayContaining(["/api/v1/progress/time?period=12w&like=like-b"]),
  );
  expect(asked.mock.calls.filter(([url]) => /Day/.test(String(url)))).toEqual([]);
});

test("a workout the period no longer has counts as All", async () => {
  wide();
  const user = userEvent.setup();
  const short = { ...full, usual: [usual[0]!, dayC] };
  const asked = server((period) => (period === "4w" ? short : full));
  open();
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  await user.click(screen.getByRole("button", { name: "Period: 12 weeks" }));
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  await waitFor(() => expect(screen.getByRole("radio", { name: "All" })).toBeChecked());
  expect(columns()).toHaveLength(3);
  expect(asked.mock.calls.map(([url]) => String(url))).toContain("/api/v1/progress/time?period=4w");
});

/** A window `width` px wide, which can be changed. */
function windowOf(width: number) {
  let px = width;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return px >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity);
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: number) => {
    px = next;
    act(() => listeners.forEach((listener) => listener()));
  };
}

const dayB = { ...full, workouts: [workout(2, "Day B", 59, null)], within: 0, predicted: 0 };
const filtering = () => server((_, like) => (like === "like-b" ? dayB : full));

test("turned narrow, where the filter is gone, everything is All again", async () => {
  const resize = windowOf(1024);
  const user = userEvent.setup();
  filtering();
  open();
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  await headline("Day B usually takes 59 min");
  resize(768);
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  expect(await headline("1 of 2 within 5 minutes of the plan")).toBeInTheDocument();
  expect(columns()).toHaveLength(3);
});

test("a failed filtered request leaves the filter, to go back with", async () => {
  wide();
  const user = userEvent.setup();
  stubProgress({
    strength: () => strength(),
    time: (_, like) => (like ? json({ error: { code: "internal" } }, 500) : full),
  });
  const { queryClient } = open();
  // The query asks again itself; without the waits between.
  queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  expect(columns()).toHaveLength(0);
  expect(screen.getByRole("radio", { name: "Day B" })).toBeChecked();
  await user.click(screen.getByRole("radio", { name: "All" }));
  expect(await headline("1 of 2 within 5 minutes of the plan")).toBeInTheDocument();
});

test("the choice moves at once, arrows go on, and old figures do not stand under it", async () => {
  wide();
  const user = userEvent.setup();
  const b = onItsWay(dayB);
  const names = { ...full, usual: [...usual, dayC] };
  server((_, like) => (like === "like-b" ? (b.answer() as never) : like ? dayB : names));
  open();
  const all = await screen.findByRole("radio", { name: "All" });
  all.focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Day B" })).toBeChecked();
  expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
  expect(columns()).toHaveLength(0);
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Day C" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Day C" })).toHaveFocus();
});

test("a period without the picked workout never shows it over an empty chart", async () => {
  wide();
  const user = userEvent.setup();
  const short = { ...full, usual: [usual[0]!, dayC] };
  const all = onItsWay(short);
  const asked = server((period, like) => {
    if (period !== "4w") return like ? dayB : full;
    return like ? timeView({ total: 32, usual: short.usual }) : (all.answer() as never);
  });
  open();
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  await headline("Day B usually takes 59 min");
  await user.click(screen.getByRole("button", { name: "Period: 12 weeks" }));
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  await all.asked;
  // Until the new period's names are there, the old answer stands, with its own words.
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Day B usually takes 59 min");
  expect(columns()).toHaveLength(1);
  expect(asked.mock.calls.map(([url]) => String(url))).not.toContain(
    "/api/v1/progress/time?period=4w&like=like-b",
  );
  await act(async () => all.arrive());
  await waitFor(() => expect(screen.getByRole("radio", { name: "All" })).toBeChecked());
  expect(columns()).toHaveLength(3);
});

test("the workouts stand by name, the headline keeps the most done one", async () => {
  wide();
  const byCount = ["Day C", "Day 10", "Day A", "Day 2"].map((workout_name, i) => ({
    ...usual[0]!,
    workout_name,
    count: 9 - i,
  }));
  server(() => ({ ...full, predicted: 0, usual: byCount }));
  open();
  await headline("Day C usually takes 65 min");
  const names = ["Day 2", "Day 10", "Day A", "Day C"];
  expect(screen.getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["All", ...names]);
  expect(within(section("Usual length")).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(names);
});

test("without any plan the chart does not say it is against one", async () => {
  server(() => ({ ...full, workouts: [workout(1, "Day B", 59, null)], predicted: 0, within: 0 }));
  open();
  await headline("Day A usually takes 65 min");
  expect(screen.getByRole("figure", { name: "Workout length" })).toBeInTheDocument();
});

test.each([
  ["the phone", false, usual],
  ["one name", true, [usual[0]!]],
])("no filter on %s", async (_, computer, names) => {
  if (computer) wide();
  server(() => ({ ...full, usual: names }));
  open();
  await headline("1 of 2 within 5 minutes of the plan");
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
});

test("under three workouts ever it says when it opens", async () => {
  server(() => timeView({ total: 2, workouts: [workout(1)], usual }));
  open();
  expect(await headline("Time opens after three workouts")).toBeInTheDocument();
  expect(screen.getByText("Then you can see how long they take next to the plan.")).toBeInTheDocument();
});

test("none in the period offers all of them", async () => {
  server(() => timeView({ total: 5 }));
  open("/progress?view=time&period=4w");
  expect(await screen.findByRole("heading", { name: "No workout times in these 4 weeks" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show all" })).toBeInTheDocument();
});

test("a workout deleted here has no column", async () => {
  server();
  const { queryClient } = open();
  await headline("1 of 2 within 5 minutes of the plan");
  queryClient.setQueryData(DELETED_KEY, new Set(["t-2"]));
  await waitFor(() => expect(columns()).toHaveLength(2));
});

test("the picked workout deleted: its name's next one is asked for, and with none, All", async () => {
  wide();
  const user = userEvent.setup();
  let now = full;
  const asked = server((_, like) => (like ? dayB : now));
  const { queryClient } = open();
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  await headline("Day B usually takes 59 min");

  now = { ...full, usual: [usual[0]!, { ...usual[1]!, session_id: "like-b2" }] };
  await act(() => queryClient.invalidateQueries({ queryKey: PROGRESS_KEY }));
  await waitFor(() =>
    expect(asked.mock.calls.map(([url]) => String(url))).toContain("/api/v1/progress/time?period=12w&like=like-b2"),
  );
  expect(screen.getByRole("radio", { name: "Day B" })).toBeChecked();

  now = { ...full, usual: [usual[0]!, dayC] };
  await act(() => queryClient.invalidateQueries({ queryKey: PROGRESS_KEY }));
  await waitFor(() => expect(screen.getByRole("radio", { name: "All" })).toBeChecked());
  expect(columns()).toHaveLength(3);
});

test("the workout asked by was deleted elsewhere: its name's figures come all the same", async () => {
  wide();
  const user = userEvent.setup();
  const usualNow = [usual[0]!, { ...usual[1]!, session_id: "like-b2" }];
  // The list on screen still has the deleted one; as the server, only a workout that is there counts.
  const asked = server((_, like) =>
    like === null ? full : like === "like-b2" ? { ...dayB, usual: usualNow } : timeView({ total: 31, usual: usualNow }),
  );
  open();
  await user.click(await screen.findByRole("radio", { name: "Day B" }));
  expect(await headline("Day B usually takes 59 min")).toBeInTheDocument();
  await waitFor(() => expect(columns()).toHaveLength(1));
  expect(asked.mock.calls.filter(([url]) => String(url).includes("like="))).toHaveLength(2);
});

afterEach(() => onlineManager.setOnline(true));

test("without signal, a workout picked after a change of period says offline", async () => {
  wide();
  const user = userEvent.setup();
  server();
  open();
  await headline("1 of 2 within 5 minutes of the plan");
  onlineManager.setOnline(false);
  await user.click(screen.getByRole("button", { name: /^Period: / }));
  await user.click(screen.getByRole("menuitemradio", { name: "4 weeks" }));
  await user.click(screen.getByRole("radio", { name: "Day B" }));
  expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
});

test("the headline keeps its room while a picked workout loads", async () => {
  wide();
  const user = userEvent.setup();
  const later = onItsWay(full);
  server((_, like) => (like ? (later.answer() as unknown as TimeAnswer) : full));
  open();
  await headline("1 of 2 within 5 minutes of the plan");
  await user.click(screen.getByRole("radio", { name: "Day B" }));
  const lead = document.querySelector<HTMLElement>(".progress-lead")!;
  expect(lead).not.toBeNull();
  expect(lead.parentElement).toHaveStyle({ visibility: "hidden" });
  act(() => later.arrive());
  await waitFor(() => expect(document.querySelector(".progress-lead")).toBeVisible());
});

test.each([
  ["failed", () => json({ error: { code: "no", message: "" } }, 500)],
  ["has no signal", () => Promise.reject(new TypeError("Failed to fetch"))],
])("a picked workout that %s leaves no gap above the filter", async (_, answer) => {
  wide();
  const user = userEvent.setup();
  server((_period, like) => (like ? (answer() as unknown as TimeAnswer) : full));
  open();
  await headline("1 of 2 within 5 minutes of the plan");
  await user.click(screen.getByRole("radio", { name: "Day B" }));
  await screen.findByRole("button", { name: "Try again" }, { timeout: 10_000 });
  expect(document.querySelector(".progress-lead")).toBeNull();
}, 20_000);
