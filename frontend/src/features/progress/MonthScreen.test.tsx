import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { DELETED_KEY, outdateProgress } from "../../api/progress";
import { figures, type MonthAnswer, monthPage, stubProgress, wallStack, type WonPlate } from "../../test/progressServer";
import { expectInOrder, fakeMe, json, renderScreen } from "../../test/render";
import { MonthScreen } from "./MonthScreen";

const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };

const plate = (value: string): WonPlate => ({
  family: "weight",
  value,
  slug: "row",
  name: "Dumbbell row",
  won_on: "2026-11-20",
});

const gain = (slug: string, name: string, percent: number, first = figures(20, 8), now = figures(25, 8)) => ({
  slug,
  name,
  percent,
  first,
  now,
});

const full = monthPage({
  workouts: 11,
  sets: 4,
  volume_kg: "61000.000",
  plates: ["25", "8"].map(plate),
  stacks: [wallStack("2026-11-02", ["row", "row"], [0]), wallStack("2026-11-04", ["row", "row"])],
  improved: [
    gain("pushdown", "Triceps pushdown", 19.2),
    gain("press", "Leg press", 4, figures(100, 8), figures(100, 10)),
    gain("curl", "Curl", 2, figures(20, 6), figures(18, 12)),
    gain("pull_up", "Pull-up", 0.4, figures(null, 10), figures(null, 12)),
  ],
  heaviest: { session_id: "w-2026-11-04", day: "2026-11-04", workout_name: "Day A", volume_kg: "7300.000", sets: 25 },
});

function open(month = "2026-11", me: unknown = fakeMe) {
  const result = renderScreen(<MonthScreen />, "/progress/months/$month", `/progress/months/${month}`);
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

const server = (answer: () => MonthAnswer | Response = () => full) =>
  stubProgress({ strength: () => json({}), month: answer });

/** The title is there at once, from the address; the wall only with the answer. */
const title = async (name: string) => {
  await screen.findByRole("heading", { level: 2, name: "The wall" });
  expect(screen.getByRole("heading", { level: 1, name })).toBeInTheDocument();
};
const section = (name: string) => screen.getByRole("heading", { level: 2, name }).closest("section")!;
const improved = () =>
  within(section("Most improved"))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-16T12:00:00Z") });
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

test("a month: the sentence and the sections in the picture's order", async () => {
  server();
  open();
  await title("November");
  expect(screen.getByText("11 workouts and 61 tonnes. Triceps pushdown grew the most.")).toBeInTheDocument();
  expectInOrder(section("2 plates won"), section("The wall"), section("Most improved"), section("Heaviest day"));
  expect(within(section("2 plates won")).getByRole("img", { name: "Dumbbell row, 25 kg plate, won" })).toBeInTheDocument();
  expect(section("2 plates won")).toHaveTextContent("20 Nov");
  expect(section("The wall")).toHaveTextContent("4 sets");
  expect(within(section("The wall")).getAllByRole("button")).toHaveLength(2);
  expect(section("Heaviest day")).toHaveTextContent("4 Nov, Day A. 7.3 tonnes in 25 sets.");
});

test("back goes to Records", async () => {
  server();
  open();
  await title("November");
  expect(screen.getByRole("link", { name: "Back to Records" })).toHaveAttribute("href", "/progress?view=records");
});

test("most improved says the weight only when it rose, and never +0%", async () => {
  server();
  open();
  await title("November");
  expect(improved()).toEqual([
    "Triceps pushdown+5 kg+19%",
    "Leg pressmore reps+4%",
    "Curlmore reps+2%",
    "Pull-up+2 reps+0.4%",
  ]);
});

test("the smallest gain still reads as one", async () => {
  server(() => ({ ...full, improved: [gain("press", "Leg press", 0.03)] }));
  open();
  await title("November");
  expect(improved()).toEqual(["Leg press+5 kg+0.1%"]);
});

test("an address is asked as written, never as part of another one", async () => {
  const fetchMock = server(() => json({ error: { code: "no", message: "" } }, 422));
  open("2026-11%3Fx");
  await noPage();
  expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/v1/progress/months/2026-11%3Fx");
});

test("in pounds the sentence, the gains and the heaviest day say pounds", async () => {
  server();
  open("2026-11", lb);
  await title("November");
  expect(screen.getByText("11 workouts and 67 tons. Triceps pushdown grew the most.")).toBeInTheDocument();
  expect(improved()[0]).toBe("Triceps pushdown+11 lb+19%");
  expect(section("Heaviest day")).toHaveTextContent("8 tons in 25 sets.");
});

test("in the new year, last December says its year", async () => {
  vi.setSystemTime(Date.parse("2027-01-03T12:00:00Z"));
  server(() => ({ ...full, month: "2026-12" }));
  open("2026-12");
  await title("December 2026");
});

test("what a month had none of is left out with its heading", async () => {
  server(() =>
    monthPage({ workouts: 1, sets: 2, stacks: [wallStack("2026-11-02", ["pull_up", "pull_up"])] }),
  );
  open();
  await title("November");
  expect(screen.getByText("1 workout.")).toBeInTheDocument();
  expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["The wall"]);
});

test("a stack opens its workout", async () => {
  const user = userEvent.setup();
  server();
  open();
  await title("November");
  await user.click(within(section("The wall")).getByRole("button", { name: /^Day A, 2 November/ }));
  expect(screen.getByRole("dialog", { name: "Day A, 2 November" })).toBeInTheDocument();
});

test("a workout deleted on this phone leaves the wall and is no longer the heaviest", async () => {
  server();
  const { queryClient } = open();
  await title("November");
  queryClient.setQueryData(DELETED_KEY, new Set(["w-2026-11-04"]));
  await waitFor(() => expect(within(section("The wall")).getAllByRole("button")).toHaveLength(1));
  expect(section("The wall")).toHaveTextContent("2 sets");
  expect(screen.queryByRole("heading", { name: "Heaviest day" })).not.toBeInTheDocument();
  queryClient.setQueryData(DELETED_KEY, new Set(["w-2026-11-02", "w-2026-11-04"]));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "The wall" })).not.toBeInTheDocument());
});

const noPage = async () => {
  expect(await screen.findByRole("heading", { level: 2, name: "There is no page for this month" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Records" })).toHaveAttribute("href", "/progress?view=records");
};

test.each([
  ["2026-12", 404],
  ["abc", 422],
  ["2026-13", 422],
])("no page for %s", async (month, status) => {
  const fetchMock = server(() => json({ error: { code: "month_not_found", message: "" } }, status));
  open(month);
  await noPage();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("a month deleted down to nothing loses its page when it is asked again", async () => {
  let gone = false;
  server(() => (gone ? json({ error: { code: "month_not_found", message: "" } }, 404) : full));
  const { queryClient } = open();
  await title("November");
  gone = true;
  await (await outdateProgress(queryClient)).asked;
  await noPage();
  // Nothing of the old page stays above it.
  expect(screen.queryByText(/grew the most/)).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Progress" })).toBeInTheDocument();
});

test("without signal it says so", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
  open();
  expect(await screen.findByRole("button", { name: "Try again" }, { timeout: 10_000 })).toBeInTheDocument();
}, 20_000);

test("opening last month's page counts as seen; an older one does not", async () => {
  server();
  open();
  await title("November");
  expect(localStorage.getItem("gt.month-seen")).toBe(`${fakeMe.id} 2026-11`);
});

test("an older month's page leaves the memory as it was", async () => {
  localStorage.setItem("gt.month-seen", `${fakeMe.id} 2026-11`);
  server(() => ({ ...full, month: "2026-10" }));
  open("2026-10");
  await title("October");
  expect(localStorage.getItem("gt.month-seen")).toBe(`${fakeMe.id} 2026-11`);
});
