import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { DELETED_KEY } from "../../api/progress";
import {
  comparison,
  figures,
  monthPage,
  type RecordsAnswer,
  recordsView,
  strength,
  stubProgress,
  timeView,
  type WonPlate,
} from "../../test/progressServer";
import { expectInOrder, fakeMe, renderScreen } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const YEAR = new Date().getFullYear();

const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };

function open(url = "/progress?view=records", me: unknown = fakeMe) {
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

const record = (n: number, over: Partial<RecordsAnswer["records"][number]> = {}) => ({
  slug: "leg_press",
  name: "Leg press",
  figures: figures(130, 12),
  day: `${YEAR}-10-${String((n % 28) + 1).padStart(2, "0")}`,
  session_id: `r-${n}`,
  ...over,
});

const many = [record(10), ...Array.from({ length: 43 }, (_, n) => record(n + 11, { figures: figures(100, 8) }))];

const month = { month: `${YEAR}-11`, workouts: 11, volume_kg: "61000.000", plates: 6 };

const full = recordsView({
  records: many,
  months: [month, { ...month, month: `${YEAR}-10` }],
  highlights: {
    heaviest_day: { session_id: "h", day: `${YEAR}-12-14`, volume_kg: "7700.000" },
    most_sets_week: { week: `${YEAR}-12-07`, sets: 66 },
    strongest_weekday: 0,
  },
});

const plate = (value: string): WonPlate => ({
  family: "weight",
  value,
  slug: "row",
  name: "Dumbbell row",
  won_on: `${YEAR}-11-20`,
});

const server = (answer: RecordsAnswer = full) =>
  stubProgress({
    strength: () => strength(),
    records: () => answer,
    month: () => monthPage({ plates: ["25", "8", "100", "120", "20"].map(plate) }),
  });

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });
const section = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("section")!;
const hall = () => within(section("Hall of records")).getAllByRole("row").slice(1);

test("leads with the newest record on its plate, and no period to choose", async () => {
  server();
  open();
  const title = await headline("Leg press, 130 kg × 12");
  expect(screen.getByText("Personal best, 11 Oct. 44 so far.")).toBeInTheDocument();
  expect(title.closest(".record-top")!.querySelector(".plate")).toHaveTextContent("130 KG");
  expect(screen.queryByRole("button", { name: /^Period/ })).not.toBeInTheDocument();
});

test("in pounds the heading, the plate and the hall say the same pounds", async () => {
  server();
  open(undefined, lb);
  const title = await headline("Leg press, 286.6 lb × 12");
  expect(title.closest(".record-top")!.querySelector(".plate")).toHaveTextContent("286.6 LB");
  expect(hall()[0]).toHaveTextContent("286.6 lb × 12");
  expect(section("Your November")).toHaveTextContent("67 tons");
  expect(section("Highlights")).toHaveTextContent("8.5 tons");
});

test("a weight of 0 is no weight, on the plate as in the heading", async () => {
  server(recordsView({ records: [record(1, { figures: figures(0, 12), name: "Pull-up" })] }));
  open();
  await headline("Pull-up, 12 reps");
  const plate = document.querySelector(".record-top .plate")!;
  expect(plate).toHaveTextContent("12 REPS");
  expect(plate).not.toHaveTextContent("KG");
});

test.each([
  [figures(null, 12), "12 reps"],
  [figures(null, null, { seconds: 90 }), "90 s"],
  [figures(null, null, { meters: 400 }), "400 m"],
  [figures(130, null), "130 kg"],
])("a record without weight or reps %#", async (values, words) => {
  server(recordsView({ records: [record(1, { figures: values, name: null, slug: "plank_hold" })] }));
  open();
  expect(await headline(`Plank hold, ${words}`)).toBeInTheDocument();
  expect(document.querySelector(".record-top .plate")).toHaveTextContent(words.toUpperCase());
});

test.each([
  ["the phone", false, 8],
  ["a computer", true, 12],
])("the hall on %s shows its newest rows, then all of them", async (_, computer, shown) => {
  if (computer) wide();
  const user = userEvent.setup();
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  expect(hall()).toHaveLength(shown);
  expect(hall()[0]).toHaveTextContent("Leg press130 kg × 1211 Oct");
  await user.click(screen.getByRole("button", { name: "All 44 records" }));
  expect(hall()).toHaveLength(44);
  await user.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(hall()).toHaveLength(shown);
});

test("nothing more to show, no button", async () => {
  server(recordsView({ records: many.slice(0, 8) }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(screen.queryByRole("button", { name: /records$/ })).not.toBeInTheDocument();
});

test("a date opens its workout", async () => {
  const user = userEvent.setup();
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  await user.click(within(hall()[0]!).getByRole("button", { name: "Leg press: open the workout of 11 Oct" }));
  expect(screen.getByRole("dialog", { name: "11 October" })).toBeInTheDocument();
});

test("two records of one workout have date buttons of their own", async () => {
  server(recordsView({ records: [record(1), record(1, { slug: "squat", name: "Squat" })] }));
  open();
  await headline("Leg press, 130 kg × 12");
  const names = within(section("Hall of records"))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
  expect(names).toEqual(["Leg press: open the workout of 2 Oct", "Squat: open the workout of 2 Oct"]);
});

test("a workout deleted here takes its records with it", async () => {
  server();
  const { queryClient } = open();
  await headline("Leg press, 130 kg × 12");
  queryClient.setQueryData(DELETED_KEY, new Set(["r-10"]));
  expect(await headline("Leg press, 100 kg × 8")).toBeInTheDocument();
});

test("the last month in a sentence with up to four of its plates", async () => {
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  const recap = section("Your November");
  expect(recap).toHaveTextContent("11 workouts, 61 tonnes and 6 new plates");
  await waitFor(() => expect(within(recap).getAllByRole("img")).toHaveLength(4));
  expect(within(recap).getByRole("img", { name: "Dumbbell row, 25 kg plate, won" })).toBeInTheDocument();
});

test.each([
  [{ volume_kg: "0", plates: 0 }, "1 workout"],
  [{ plates: 0 }, "1 workout and 61 tonnes"],
  [{ volume_kg: "0", plates: 1 }, "1 workout and 1 new plate"],
])("a month leaves out what it had none of %#", async (over, words) => {
  server(recordsView({ records: many, months: [{ ...month, workouts: 1, ...over }] }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(within(section("Your November")).getByText(words, { selector: "p" })).toBeInTheDocument();
});

test("a month of another year says it", async () => {
  server(recordsView({ months: [{ ...month, month: `${YEAR - 1}-12` }] }));
  open();
  expect(await screen.findByRole("heading", { name: `Your December ${YEAR - 1}` })).toBeInTheDocument();
});

test("highlights", async () => {
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  const items = within(section("Highlights")).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Heaviest day14 Dec, 7.7 tonnes",
    "Most sets in a week66 sets",
    "Strongest weekdayMonday",
  ]);
});

test("a highlight with nothing to say is left out, and all of them with their heading", async () => {
  server({ ...full, highlights: { ...full.highlights, strongest_weekday: null } });
  open();
  await headline("Leg press, 130 kg × 12");
  expect(within(section("Highlights")).getAllByRole("listitem")).toHaveLength(2);
});

test("no highlights at all, no heading", async () => {
  server(recordsView({ records: many }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(screen.queryByRole("heading", { name: "Highlights" })).not.toBeInTheDocument();
});

test("the phone has the month and highlights before the hall", async () => {
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  expectInOrder(section("Your November"), section("Highlights"), section("Hall of records"));
});

test("a computer has the hall first", async () => {
  wide();
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  expectInOrder(section("Hall of records"), section("Your November"), section("Highlights"));
});

test("before the first record it says so, and still shows the months", async () => {
  server(recordsView({ months: [month] }));
  open();
  expect(await headline("Your first record is close")).toBeInTheDocument();
  expect(screen.getByText("Beat any lift you have done before and it lands here with its date.")).toBeInTheDocument();
  expect(section("Your November")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Hall of records" })).not.toBeInTheDocument();
});

const less = comparison({
  lifts: [{ slug: "row", name: "Cable row", before: figures(45, null), now: figures(40, null), result: "less" }],
  ready: true,
  since: `${YEAR}-09-01`,
});
const over = timeView({
  workouts: [{ session_id: "t", day: `${YEAR}-10-02`, workout_name: "Day A", actual_s: 5400, predicted_s: 3600 }],
  predicted: 1,
  usual: [{ workout_name: "Day A", session_id: "t", predicted_s: 3600, actual_s: 5400, count: 1 }],
  total: 3,
});

test.each([
  ["a phone", false],
  ["a computer", true],
])("nothing in the three views is red on %s", async (_, computer) => {
  if (computer) wide();
  const user = userEvent.setup();
  stubProgress({
    strength: () => strength(),
    records: () => full,
    month: () => monthPage(),
    compare: () => less,
    time: () => over,
  });
  open("/progress?view=compare");
  const red = () => document.querySelector('[class*="danger"], [class*="warn"], [class*="alert"], [class*="error"]');
  await headline("0 of 1 lift went up");
  expect(screen.getByText("−5 kg")).toBeInTheDocument();
  expect(red()).toBeNull();
  await user.click(screen.getByRole("link", { name: "Time" }));
  await headline("0 of 1 within 5 minutes of the plan");
  expect(red()).toBeNull();
  await user.click(screen.getByRole("link", { name: "Records" }));
  await headline("Leg press, 130 kg × 12");
  expect(red()).toBeNull();
});

const months = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    ...month,
    // Newest first, from November of this year back into the one before.
    month: n < 11 ? `${YEAR}-${String(11 - n).padStart(2, "0")}` : `${YEAR - 1}-${String(23 - n).padStart(2, "0")}`,
    workouts: n === 2 ? 1 : 12,
  }));
const earlier = () =>
  within(section("Earlier months"))
    .getAllByRole("link")
    .map((link) => link.textContent);

test("the last month has a way to its page", async () => {
  server();
  open();
  await headline("Leg press, 130 kg × 12");
  expect(within(section("Your November")).getByRole("link", { name: "Open November" })).toHaveAttribute(
    "href",
    `/progress/months/${YEAR}-11`,
  );
});

test("earlier months: three newest, then all of them in place", async () => {
  const user = userEvent.setup();
  server(recordsView({ records: many, months: months(14) }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(earlier()).toEqual(["October12 workouts", "September1 workout", "August12 workouts"]);
  expect(within(section("Earlier months")).getAllByRole("link")[0]).toHaveAttribute(
    "href",
    `/progress/months/${YEAR}-10`,
  );
  await user.click(screen.getByRole("button", { name: "All 13 months" }));
  expect(earlier()).toHaveLength(13);
  expect(earlier().at(-1)).toBe(`October ${YEAR - 1}12 workouts`);
  await user.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(earlier()).toHaveLength(3);
});

test("with three earlier months there is nothing more to show", async () => {
  server(recordsView({ records: many, months: months(4) }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(screen.queryByRole("button", { name: /months$/ })).not.toBeInTheDocument();
});

test("with one month there are no earlier ones", async () => {
  server(recordsView({ records: many, months: months(1) }));
  open();
  await headline("Leg press, 130 kg × 12");
  expect(screen.queryByRole("heading", { name: "Earlier months" })).not.toBeInTheDocument();
});

test.each([
  ["a phone, at the end", false, ["Your November", "Hall of records", "Earlier months"]],
  ["a computer, after the highlights", true, ["Hall of records", "Highlights", "Earlier months"]],
])("earlier months on %s", async (_, computer, order) => {
  if (computer) wide();
  server({ ...full, months: months(2) });
  open();
  await headline("Leg press, 130 kg × 12");
  expectInOrder(...order.map(section));
});

test("before the first record the earlier months are there too", async () => {
  server(recordsView({ months: months(2) }));
  open();
  await headline("Your first record is close");
  expectInOrder(section("Your November"), section("Earlier months"));
});
