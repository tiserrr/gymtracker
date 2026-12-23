import { screen, within } from "@testing-library/react";

import { ME_KEY } from "../../api/client";
import {
  liftOf,
  type PlatesAnswer,
  platesView,
  strength,
  type Strength,
  stubProgress,
  type WonPlate,
} from "../../test/progressServer";
import { fakeMe, renderScreen } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const YEAR = new Date().getFullYear();
const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };
const consenting = { ...fakeMe, health_consent: true };

function open(url = "/progress?view=plates", me: unknown = fakeMe) {
  const result = renderScreen(<ProgressScreen />, "/progress", url);
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

const trained: Strength["lifts"] = [
  { slug: "row", name: "Dumbbell row", best: { kg: "24.000", reps: 12, seconds: null, meters: null }, results: ["first"] },
];

const won = (value: string, day: string, over: Partial<WonPlate> = {}): WonPlate => ({
  family: "weight",
  value,
  slug: "row",
  name: "Dumbbell row",
  won_on: `${YEAR}-${day}`,
  ...over,
});

const goal = { slug: "row", name: "Dumbbell row", family: "weight" as const, next: "25", now: "24", to_go: "1", fraction: 0.8 };

type Road = NonNullable<PlatesAnswer["road"]>;
const road = (over: Partial<Road> = {}): Road => ({
  slug: "row",
  name: "Dumbbell row",
  last: won("20", "10-12"),
  held: null,
  goal,
  next: "25",
  now: "24",
  far: "30",
  pace_weeks: 2,
  ...over,
});

const points = [18, 20, 22, 24].map((kg, i) => ({ day: `${YEAR}-10-0${i + 1}`, kg: String(kg), record: i > 0 }));

const collection = [
  won("130", "12-11", { slug: "press", name: "Leg press" }),
  won("25", "11-27", { family: "workouts", slug: null, name: null }),
  won("100", "11-16", { family: "lifted", slug: null, name: null }),
  won("20", "10-12"),
  won("1", "09-28", { family: "workouts", slug: null, name: null }),
];

const coming: PlatesAnswer["coming"] = [
  { slug: null, name: null, family: "workouts", next: "50", now: "32", to_go: "18", fraction: 0.28 },
  { slug: null, name: null, family: "lifted", next: "200", now: "163.400", to_go: "36.600", fraction: 0.63 },
];

const full: Partial<PlatesAnswer> = {
  road: road(),
  ladder: ["20", "25"],
  points,
  plates: collection,
  months: [
    { month: `${YEAR}-09`, count: 1 },
    { month: `${YEAR}-10`, count: 10 },
  ],
  coming,
};

function server(plates: Partial<PlatesAnswer>, workouts = 32, over: Partial<Strength> = {}) {
  return stubProgress({
    strength: () => strength({ workouts, lifts: trained, ...over }),
    plates: () => platesView(plates),
    lift: () => liftOf([]),
  });
}

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });
const section = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("section")!;
const rings = (scope: Element) => scope.querySelectorAll(".plate__ring");

test("says how far the next plate is, and how long at this pace", async () => {
  server(full);
  open();
  expect(await headline("Dumbbell row, 1 kg to the 25")).toBeInTheDocument();
  expect(screen.getByText("About 2 weeks at your recent pace. An estimate.")).toBeInTheDocument();
});

test.each([
  [1, "About 1 week at your recent pace. An estimate."],
  [null, "Reach the weight for one clean rep and the plate is yours."],
])("with a pace of %s", async (pace_weeks, words) => {
  server({ ...full, road: road({ pace_weeks }) });
  open();
  expect(await screen.findByText(words)).toBeInTheDocument();
});

test("the road goes from the plate won to the next one and the one after", async () => {
  server(full);
  open();
  const list = await screen.findByRole("list", { name: "Plates of Dumbbell row" });
  const [last, next, after] = within(list).getAllByRole("listitem");
  expect(within(last!).getByRole("img", { name: "Dumbbell row, 20 kg plate, won" })).toBeInTheDocument();
  expect(last).toHaveTextContent(/Won12 Oct$/);
  expect(within(next!).getByRole("img", { name: "Dumbbell row, 25 kg plate, 1 kg to go" })).toBeInTheDocument();
  expect(next).toHaveTextContent(/next plate/i);
  expect(next).toHaveTextContent("You're at 24 kg");
  expect(rings(next!)).toHaveLength(1);
  expect(within(after!).getByRole("img", { name: "Dumbbell row, 30 kg plate" })).toBeInTheDocument();
  expect(after).toHaveTextContent(/30 kgAfter that$/);
  expect(list).toHaveClass("road--won"); // the bar through it
});

test("without a plate won the road has no bar", async () => {
  server({ ...full, road: road({ last: null }) });
  open();
  const list = await screen.findByRole("list", { name: "Plates of Dumbbell row" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(list).not.toHaveClass("road--won");
});

test.each([
  ["pain", consenting, "Same weight as last time: you noted pain then."],
  ["pain", fakeMe, null],
  ["deload", fakeMe, "Deload week: same weight, fewer sets."],
] as const)("a lift held for %s shows its road without a goal", async (held, me, sentence) => {
  server({ ...full, road: road({ held, goal: null, pace_weeks: null }) });
  open("/progress?view=plates", me);
  expect(await headline("Dumbbell row")).toBeInTheDocument();
  if (sentence) expect(screen.getByText(sentence)).toBeInTheDocument();
  if (held === "pain" && !sentence) expect(document.body).not.toHaveTextContent(/pain|deload/i);
  const list = screen.getByRole("list", { name: "Plates of Dumbbell row" });
  const [last, next, after] = within(list).getAllByRole("listitem");
  expect(rings(last!)).toHaveLength(1);
  for (const [item, weight] of [[next!, "25"], [after!, "30"]] as const) {
    expect(rings(item)).toHaveLength(0);
    expect(item.querySelector(".plate--far")).not.toBeNull();
    expect(within(item).getByRole("img", { name: `Dumbbell row, ${weight} kg plate` })).toBeInTheDocument();
    expect(item).toHaveTextContent(new RegExp(`${weight} kg$`));
  }
  expect(screen.getByText("You're at 24 kg")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Next plate|After that|to go|to the|pace/);
  expect(within(list).queryByRole("img", { name: /to go/ })).not.toBeInTheDocument();
});

test("draws the lift against its plates from its fourth session", async () => {
  server(full);
  const first = open();
  expect(await screen.findByRole("heading", { level: 3, name: "Dumbbell row" })).toBeInTheDocument();
  expect(section("Dumbbell row")).toHaveTextContent("Heaviest set against each plate");
  expect(
    within(section("Dumbbell row")).getByRole("img", {
      name: /^Dumbbell row: Heaviest set\..*Plates won: 20 kg\. Not yet: 25 kg/,
    }),
  ).toBeInTheDocument();
  first.unmount();

  server({ ...full, points: points.slice(1) });
  open();
  await headline("Dumbbell row, 1 kg to the 25");
  expect(screen.queryByRole("heading", { level: 3, name: "Dumbbell row" })).not.toBeInTheDocument();
});

test("the collection lists every plate with its name and day, newest first", async () => {
  server({ ...full, plates: [...collection, won("10", "09-20", { won_on: `${YEAR - 1}-09-20` })] });
  open();
  expect(await screen.findByRole("heading", { name: "Your collection, 6 plates" })).toBeInTheDocument();
  const items = within(section("Your collection, 6 plates")).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector(".collection__caption")!.textContent)).toEqual([
    "Leg press11 Dec",
    "25 workouts27 Nov",
    "100 tonnes16 Nov",
    "Dumbbell row12 Oct",
    "First workout28 Sep",
    `Dumbbell row20 Sep ${YEAR - 1}`,
  ]);
  expect(within(items[0]!).getByRole("img", { name: "Leg press, 130 kg plate, won" })).toBeInTheDocument();
  expect(within(items[1]!).getByRole("img", { name: "25 workouts plate, won" })).toBeInTheDocument();
});

test("one plate is one plate, and pounds are lifted in tons", async () => {
  server({ plates: [won("100", "11-16", { family: "lifted", slug: null, name: null })] });
  open("/progress?view=plates", lb);
  expect(await headline("Your collection, 1 plate")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "100 tons plate, won" })).toBeInTheDocument();
  expect(document.querySelector(".collection__caption")).toHaveTextContent("100 tons");
  // No lift with plates: no road and no second heading.
  expect(screen.queryByRole("list", { name: /^Plates of/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 3, name: /collection/ })).not.toBeInTheDocument();
});

test("plates by month come with the eighth workout", async () => {
  server(full, 7);
  const first = open();
  await headline("Dumbbell row, 1 kg to the 25");
  expect(screen.queryByRole("heading", { name: "Plates won by month" })).not.toBeInTheDocument();
  first.unmount();

  server(full, 8);
  open();
  expect(await screen.findByRole("heading", { name: "Plates won by month" })).toBeInTheDocument();
  expect(
    within(section("Plates won by month")).getByRole("img", { name: /October: 10 plates/ }),
  ).toBeInTheDocument();
});

test("says what else is coming", async () => {
  server(full);
  open();
  expect(await screen.findByText("18 workouts to 50")).toBeInTheDocument();
  expect(screen.getByText("37 tonnes to 200")).toBeInTheDocument();
  expect(within(section("Also coming")).getByRole("img", { name: /50 workouts plate, 18 workouts to go/ })).toBeInTheDocument();
});

test("one workout to go is one workout", async () => {
  server({ plates: collection, coming: [{ ...coming[0]!, next: "5", now: "4", to_go: "1" }] });
  open();
  expect(await screen.findByText("1 workout to 5")).toBeInTheDocument();
});

test.each([
  ["unweighted", "Weight plates come with lifts done with weight and reps."],
  ["one_side", "Its first plate needs a weight logged on both sides."],
  [null, "No sessions of Bench press yet"],
] as const)("a chosen lift without a road (%s) says why, then the collection", async (no_road, words) => {
  server({ plates: collection, no_road, coming });
  open("/progress?view=plates&lift=row");
  // The name is the library's, which the fake server answers with its one exercise.
  expect(await headline("Bench press")).toBeInTheDocument();
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 3, name: "Your collection, 5 plates" })).toBeInTheDocument();
});

test("a chosen lift not trained in the period keeps its road and says so in place of the chart", async () => {
  server({ ...full, points: [] }, 32, { lifts: [] });
  open("/progress?view=plates&period=4w&lift=row");
  expect(await screen.findByText("No Dumbbell row in these 4 weeks")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute(
    "href",
    "/progress?view=plates&period=all&lift=row",
  );
  expect(screen.getByRole("list", { name: "Plates of Dumbbell row" })).toBeInTheDocument();
});

test("before the first workout there is one sentence", async () => {
  server({ coming: [coming[0]!] }, 0);
  open();
  expect(await screen.findByText("Your first plate comes with your first workout.")).toBeInTheDocument();
  expect(screen.queryByText(/to 50/)).not.toBeInTheDocument();
});
