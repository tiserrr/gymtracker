import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { Today } from "../../api/queries";
import { recordsView } from "../../test/progressServer";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { boardAnswer } from "../../test/todayFixtures";
import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { TodayScreen } from "./TodayScreen";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";
const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";
const lb = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };

const bench = exerciseItem("i-1", "bench_press", [repsSet("p1", 90)]);
const planOut = {
  id: PLAN_ID,
  is_active: true,
  revision_id: "00000000-0000-4000-8000-0000000000aa",
  prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
  document: {
    name: "Invented plan",
    notes: "",
    schedule: "weekdays",
    workouts: [{ id: "w-a", name: "Day A", notes: "", weekday: 0, sections: [{ id: "s-1", name: null, items: [bench] }] }],
  },
};

const planned = (over: Partial<Today> = {}): Today => ({
  plan_id: PLAN_ID,
  workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3600, reason: "weekday" }],
  week: [{ workout_id: "w-a", name: "Day A", weekday: 0, predicted_s: 3600, state: "today", done_on: null }],
  next: null,
  done_this_week: 0,
  done_sessions: [],
  rotated_from: null,
  active_session_id: null,
  unseen_agent_changes: [],
  ...over,
});

const november = recordsView({
  months: [{ month: "2026-11", workouts: 13, volume_kg: "66000.000", plates: 2 }],
});

interface Options {
  today?: Today;
  records?: () => Response | Promise<Response>;
  me?: unknown;
}

function render({ today = planned(), records = () => json(november), me = fakeMe }: Options = {}) {
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(today),
    "POST /api/v1/workouts/prepare": () =>
      json(prepared([bench], [preparedItem("i-1", "bench_press", "Bench press")])),
    "GET /api/v1/progress/board": () => json(boardAnswer()),
    "GET /api/v1/progress/records": records,
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(planOut),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-a", workout_name: "Day A" }),
  });
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, me);
  const asked = (path: string) => fetchMock.mock.calls.filter(([input]) => String(input).includes(path)).length;
  return { ...result, fetchMock, asked };
}

const on = (date: string) =>
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(`${date}T12:00:00Z`) });
const card = () => screen.findByText(/^Your .+ is ready\./);
const noCard = () => expect(screen.queryByText(/is ready\./)).not.toBeInTheDocument();
/** Today and its figures are on screen, so a card that was coming has had its turn. */
async function settled() {
  await screen.findByText("Bench press");
  await screen.findByRole("heading", { name: "Nearly yours" });
}

beforeEach(() => {
  localStorage.clear();
  on("2026-12-01");
});
afterEach(() => vi.useRealTimers());

test.each(["2026-12-01", "2026-12-07"])("on %s last month is ready", async (date) => {
  on(date);
  render();
  expect(await card()).toHaveTextContent("Your November is ready. 13 workouts and 66 tonnes.");
  expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/progress/months/2026-11");
  expect(screen.getByRole("button", { name: "Close, your November" })).toHaveTextContent("Close");
});

test.each(["2026-12-08", "2026-12-31"])("on %s there is no card and nothing is asked", async (date) => {
  on(date);
  const { asked } = render();
  await settled();
  noCard();
  expect(asked("/progress/records")).toBe(0);
});

// The UTC date of both instants is the other side of the month's first day.
test.each([
  ["already December where the user is", "2026-11-30T20:00:00Z", "Pacific/Auckland", 1],
  ["still November where the user is", "2026-12-01T02:00:00Z", "America/New_York", 0],
])("the card goes by the user's own zone: %s", async (_, instant, timezone, shown) => {
  vi.setSystemTime(Date.parse(instant));
  render({ me: { ...fakeMe, settings: { ...fakeMe.settings, timezone } } });
  await settled();
  if (shown) expect(await card()).toHaveTextContent("Your November is ready.");
  else noCard();
});

test("on New Year's Day it is December, with its year, in pounds", async () => {
  on("2027-01-01");
  render({
    me: lb,
    records: () => json(recordsView({ months: [{ ...november.months[0]!, month: "2026-12" }] })),
  });
  expect(await card()).toHaveTextContent("Your December 2026 is ready. 13 workouts and 73 tons.");
});

test("a month of lifts without weight says only its workouts", async () => {
  render({ records: () => json(recordsView({ months: [{ ...november.months[0]!, volume_kg: "0" }] })) });
  expect(await card()).toHaveTextContent(/13 workouts\.$/);
});

test.each([
  ["no month at all", []],
  ["only an older month", [{ ...november.months[0]!, month: "2026-10" }]],
])("%s: no card", async (_, months) => {
  const { asked } = render({ records: () => json(recordsView({ months })) });
  await settled();
  await waitFor(() => expect(asked("/progress/records")).toBe(1));
  noCard();
});

test.each([
  ["still on its way", () => new Promise<Response>(() => undefined)],
  ["failed", () => json({ error: { code: "no", message: "" } }, 500)],
  ["without signal", () => Promise.reject(new TypeError("Failed to fetch"))],
])("an answer %s leaves Today as it is", async (_, records) => {
  render({ records });
  await settled();
  noCard();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

test("not while a workout is going on", async () => {
  const { asked } = render({ today: planned({ active_session_id: SESSION_ID }) });
  await screen.findByRole("button", { name: "Resume" });
  await settled();
  noCard();
  expect(asked("/progress/records")).toBe(0);
});

test("not on the first day without a plan", async () => {
  const { asked } = render({ today: planned({ plan_id: null, workouts: [], week: [] }) });
  await screen.findByRole("button", { name: "Use the sample plan" }).catch(() => undefined);
  noCard();
  expect(asked("/progress/records")).toBe(0);
});

test("Close keeps it closed on this device, sends nothing, and it is back next month", async () => {
  const user = userEvent.setup();
  const first = render();
  await card();
  await settled();
  await user.click(screen.getByRole("button", { name: "Close, your November" }));
  noCard();
  expect(localStorage.getItem("gt.month-seen")).toBe(`${fakeMe.id} 2026-11`);
  const sent = first.fetchMock.mock.calls.filter(
    ([input, init]) => init?.method && init.method !== "GET" && !String(input).includes("prepare"),
  );
  expect(sent).toEqual([]);
  // The focus goes to what stood after the card.
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Nearly yours" }));
  first.unmount();

  const second = render();
  await settled();
  noCard();
  expect(second.asked("/progress/records")).toBe(0);
  second.unmount();

  on("2027-01-02");
  render({ records: () => json(recordsView({ months: [{ ...november.months[0]!, month: "2026-12" }] })) });
  expect(await card()).toHaveTextContent("December");
});

test("Open counts as seen", async () => {
  const user = userEvent.setup();
  render();
  await card();
  await user.click(screen.getByRole("link", { name: "Open" }));
  expect(localStorage.getItem("gt.month-seen")).toBe(`${fakeMe.id} 2026-11`);
});

test("storage that refuses: the card still goes until the app is opened again", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("refused");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("refused");
  });
  // A month of its own: what is held in memory outlives the test.
  on("2026-06-02");
  const may = () => json(recordsView({ months: [{ ...november.months[0]!, month: "2026-05" }] }));
  const user = userEvent.setup();
  const first = render({ records: may });
  await card();
  await user.click(screen.getByRole("button", { name: "Close, your May" }));
  noCard();
  first.unmount();
  render({ records: may });
  await settled();
  noCard();
  vi.restoreAllMocks();
});

test("on a phone it stands after the exercises and before Nearly yours", async () => {
  render();
  const line = await card();
  await settled();
  expectInOrder(screen.getByText("Bench press"), line, screen.getByRole("heading", { name: "Nearly yours" }));
});

test("on a computer it is a row of its own under the exercises and the plate", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  render();
  const line = await card();
  const root = line.closest(".today")!;
  await within(root as HTMLElement).findByRole("heading", { name: "Nearly yours" });
  const parts = [...root.children].map((part) => part.className);
  expect(parts.findIndex((name) => name.includes("today__month"))).toBe(2);
});
