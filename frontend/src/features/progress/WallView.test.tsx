import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import {
  liftOf,
  stubProgress,
  strength,
  type Strength,
  type WallAnswer,
  wallStack,
  wallView,
} from "../../test/progressServer";
import { fakeMe, json, renderScreen } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };

function open(url = "/progress?view=wall", me: unknown = fakeMe) {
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

/** `n` invented workouts, one a day from 1 October 2026, of three sets each. */
function days(n: number, lifts = ["squat", "bench", "bench"]) {
  return Array.from({ length: n }, (_, i) =>
    wallStack(new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), lifts, i === 0 ? [1] : []),
  );
}

const trained: Strength["lifts"] = [
  { slug: "bench", name: "Bench press", best: { kg: "55.000", reps: 7, seconds: null, meters: null }, results: ["first"] },
];

function server(wall: Partial<WallAnswer>, workouts = 24, over: Partial<Strength> = {}) {
  return stubProgress({
    strength: () => strength({ workouts, lifts: trained, ...over }),
    wall: () => wallView(wall),
    lift: () => liftOf([{ date: "2026-09-28", kg: 45, reps: 6 }]),
  });
}

const headline = (name: string) => screen.findByRole("heading", { level: 2, name });
const stacks = () => [...document.querySelectorAll<HTMLElement>(".wall__stack")];
const blockSide = () => document.querySelector<HTMLElement>(".wall")!.style.getPropertyValue("--wall-block");

test("says how many sets and how much weight, over a wall of every workout", async () => {
  server({ stacks: days(12), sets: 710, volume_kg: "163200.000" });
  open();
  expect(await headline("710 sets and 163 tonnes")).toBeInTheDocument();
  expect(screen.getByText("Each block is a set. Brass is a personal best.")).toBeInTheDocument();
  expect(stacks()).toHaveLength(12);
  expect(blockSide()).toBe("10px");
});

test.each([
  ["6440.000", fakeMe, "36 sets and 6.4 tonnes"],
  ["1000.000", fakeMe, "36 sets and 1 tonne"],
  ["0", fakeMe, "36 sets"],
  ["9071.847", lb, "36 sets and 10 tons"],
])("%s kg lifted reads %s", async (volume_kg, me, words) => {
  server({ stacks: days(12), volume_kg });
  open("/progress?view=wall", me);
  expect(await headline(words)).toBeInTheDocument();
});

test("one workout ever starts the wall, with large blocks", async () => {
  server({ stacks: days(1) }, 1);
  open();
  expect(await screen.findByText("Your wall starts here.")).toBeInTheDocument();
  expect(blockSide()).toBe("24px");
});

test.each([
  [3, "20px"],
  [4, "16px"],
  [11, "16px"],
])("%i workouts on a phone have blocks of %s", async (n, side) => {
  server({ stacks: days(n) });
  open();
  await screen.findByRole("list");
  expect(blockSide()).toBe(side);
});

test("on a computer a few workouts have blocks of 14", async () => {
  wide();
  server({ stacks: days(8) });
  open();
  await waitFor(() => expect(blockSide()).toBe("14px"));
});

test("a chosen lift keeps its blocks, the others step back, and each stack says how many", async () => {
  server({ stacks: days(2, ["squat", "bench", "bench"]), lift_sets: 4 });
  open("/progress?view=wall&lift=bench");
  expect(await headline("4 sets of Bench press")).toBeInTheDocument();
  expect(screen.getByText("Every other block steps back.")).toBeInTheDocument();
  const [first] = stacks();
  const back = [...first!.querySelectorAll(".wall__block")].map((b) => b.classList.contains("wall__block--back"));
  expect(back).toEqual([true, false, false]);
  // The brass block of the other lift steps back too.
  expect(
    within(first!).getByRole("button", { name: "Day A, 1 October, 3 sets, 1 personal best, 2 sets of Bench press" }),
  ).toBeInTheDocument();
});

test("names the month above its first workout, with the year when it is not this one", async () => {
  const year = new Date().getFullYear();
  server({
    stacks: [
      wallStack(`${year - 1}-12-28`, ["squat"]),
      wallStack(`${year - 1}-12-30`, ["squat"]),
      wallStack(`${year}-01-04`, ["squat"]),
      wallStack(`${year}-01-06`, ["squat"]),
    ],
  });
  open();
  await screen.findByRole("list");
  expect(stacks().map((stack) => stack.querySelector(".wall__month")!.textContent)).toEqual([
    `December ${year - 1}`,
    "",
    "January",
    "",
  ]);
});

test("a phone shows the newest 12 workouts and 12 more each time, oldest first", async () => {
  const user = userEvent.setup();
  server({ stacks: days(30) });
  open();
  await screen.findByRole("list");
  const said = () => stacks().map((stack) => within(stack).getByRole("button").getAttribute("aria-label")!);
  expect(said()).toHaveLength(12);
  expect(said()[0]).toContain("19 October");
  await user.click(screen.getByRole("button", { name: "Show older" }));
  expect(said()).toHaveLength(24);
  expect(said()[0]).toContain("7 October");
  // The focus follows to what came.
  expect(within(stacks()[0]!).getByRole("button")).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Show older" }));
  expect(said()).toHaveLength(30);
  expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
});

test("a computer shows every workout, and of more than 400 the newest 100 first", async () => {
  wide();
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  server({ stacks: days(401, ["squat"]) });
  open();
  await waitFor(() => expect(stacks()).toHaveLength(100));
  const newest = () => within(stacks().at(-1)!).getByRole("button").getAttribute("aria-label");
  const last = newest();
  expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
  // The rest is asked for just after the first are drawn, so each look draws the frames so far.
  await waitFor(() => {
    frames.splice(0).forEach((frame) => frame(0));
    expect(stacks()).toHaveLength(401);
  });
  expect(newest()).toBe(last);
});

const thisYear = new Date().getFullYear();
const weeks = [
  { week: `${thisYear}-12-07`, volume_kg: "16800.000" },
  { week: `${thisYear}-12-14`, volume_kg: "7700.000" },
];

test("weight lifted each week comes with the fourth workout, with its table", async () => {
  const user = userEvent.setup();
  server({ stacks: days(3), weeks }, 3);
  const first = open();
  await screen.findByRole("list");
  expect(screen.queryByRole("heading", { name: "Tonnes each week" })).not.toBeInTheDocument();
  first.unmount();

  server({ stacks: days(4), weeks }, 4);
  open();
  expect(await screen.findByRole("heading", { level: 3, name: "Tonnes each week" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Tonnes each week" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual([
    "WeekTonnes",
    "7 Dec16.8",
    "14 Dec7.7",
  ]);
});

test("weeks and stacks of another year say which one", async () => {
  const user = userEvent.setup();
  const past = [{ week: "2024-12-09", volume_kg: "16800.000" }, ...weeks];
  server({ stacks: [wallStack("2024-12-10", ["squat"]), ...days(3)], weeks: past }, 4);
  open();
  expect(await screen.findByRole("button", { name: /, 10 December 2024, 1 set$/ })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: /Week of 9 December 2024: 16\.8 tonnes/ })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Tonnes each week" });
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent("9 Dec 202416.8");
});

test("a trained week without any weight is left blank, not at zero", async () => {
  const user = userEvent.setup();
  server({ stacks: days(4), weeks: [weeks[0]!, { week: `${thisYear}-12-14`, volume_kg: "0" }] }, 4);
  open();
  await user.click(await screen.findByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Tonnes each week" });
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  expect(screen.queryByRole("img", { name: /: 0 tonnes/ })).not.toBeInTheDocument();
});

test("weeks all without weight have no chart", async () => {
  server({ stacks: days(4), weeks: [{ week: `${thisYear}-12-14`, volume_kg: "0" }] }, 4);
  open();
  await screen.findByRole("list");
  expect(screen.queryByRole("heading", { name: "Tonnes each week" })).not.toBeInTheDocument();
});

test.each(["wall", "plates"])("an unknown lift on %s is not found, and offers all of them", async (view) => {
  const missing = () => json({ error: { code: "exercise_not_found" } }, 404);
  stubProgress({
    strength: () => strength({ workouts: 24, lifts: trained }),
    wall: missing,
    plates: missing,
  });
  open(`/progress?view=${view}&lift=gone`);
  expect(await screen.findByText("This lift was not found")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "All lifts" })).toBeInTheDocument();
});

test("pound users lift tons each week", async () => {
  server({ stacks: days(4), weeks }, 4);
  open("/progress?view=wall", lb);
  expect(await screen.findByRole("heading", { name: "Tons each week" })).toBeInTheDocument();
});

const muscles = ["lats", "shoulders", "quadriceps", "chest", "biceps", "triceps", "hamstrings"].map(
  (muscle, i) => ({ muscle, sets: String(20 - i - (i === 6 ? 8.5 : 0)) }),
);

test("sets per muscle shows the six most, and all on request, halves too", async () => {
  const user = userEvent.setup();
  server({ stacks: days(4), muscles });
  open();
  const table = await screen.findByRole("table", { name: "Sets per muscle" });
  expect(within(table).getAllByRole("row")).toHaveLength(6);
  expect(within(table).getByRole("rowheader", { name: "Lats" })).toBeInTheDocument();
  expect(within(table).queryByText("Hamstrings")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show all 7 muscles" }));
  expect(within(table).getAllByRole("row")).toHaveLength(7);
  expect(within(table).getByRole("row", { name: "Hamstrings 5.5" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(within(table).getAllByRole("row")).toHaveLength(6);
});

test("a balance with nothing on one side is left out, and with both gone so is its heading", async () => {
  server({ stacks: days(4), balance: { push: 9, pull: 15, front: 6, back: 0 } });
  const first = open();
  expect(await screen.findByRole("heading", { name: "Balance, in sets" })).toBeInTheDocument();
  expect(document.body).toHaveTextContent("Push 9");
  expect(document.body).not.toHaveTextContent("Front of legs");
  first.unmount();

  server({ stacks: days(4), balance: { push: 9, pull: 0, front: 0, back: 3 } });
  open();
  await screen.findByRole("list");
  expect(screen.queryByRole("heading", { name: "Balance, in sets" })).not.toBeInTheDocument();
});

test("a lift not trained in the period says so and offers all of them", async () => {
  server({ stacks: days(3), lift_sets: 0 });
  open("/progress?view=wall&period=4w&lift=bench");
  expect(await screen.findByText("No Bench press in these 4 weeks")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute(
    "href",
    "/progress?view=wall&period=all&lift=bench",
  );
});

test("a period without a workout says so", async () => {
  server({ stacks: [] });
  open("/progress?view=wall&period=4w");
  expect(await screen.findByText("No workouts in these 4 weeks")).toBeInTheDocument();
});

test("before the first workout there is one sentence and a way to Today", async () => {
  server({ stacks: [] }, 0);
  open();
  expect(await screen.findByText("Your wall starts with your first workout.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Today" })).toBeInTheDocument();
});
