import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { db, rememberUser } from "../offline/db";
import { deletedByUser } from "../offline/marks";
import { onDeleted, onSynced } from "../offline/sync";
import { wallStack, wallView } from "../test/progressServer";
import { fakeMe, json, onItsWay, stubFetch } from "../test/render";
import { setQueryClient } from "./client";
import { exerciseProgressQuery, platesQuery, strengthQuery, wallQuery } from "./progress";
import { activatePlan, createPlan, deletePlan, planChanged, saveSettings, tryReferencePlan } from "./queries";

const views = [
  strengthQuery("12w").queryKey,
  wallQuery("12w", "bench").queryKey,
  platesQuery("4w").queryKey,
  exerciseProgressQuery("bench", "1y").queryKey,
  exerciseProgressQuery("bench").queryKey,
];

function seeded() {
  const client = new QueryClient();
  setQueryClient(client);
  for (const key of views) client.setQueryData<unknown>(key as readonly unknown[], {});
  return { client, stale: () => views.every((key) => client.getQueryState(key)!.isInvalidated) };
}

test.each([
  ["a changed plan", () => planChanged("p1")],
  ["another followed plan", () => activatePlan("p1")],
  ["a deleted plan", () => deletePlan("p1")],
  ["a first plan, followed at once", () => createPlan({} as never)],
])("%s makes every Progress answer stale: held lifts come from the plan", async (_, change) => {
  stubFetch({
    "GET /api/v1/plans": () => json([]),
    "POST /api/v1/plans": () => json({ id: "p1", is_active: false }),
    "POST /api/v1/plans/p1/activate": () => json({ id: "p1", is_active: true }),
    "DELETE /api/v1/plans/p1": () => new Response(null, { status: 204 }),
  });
  const { stale } = seeded();
  await change();
  expect(stale()).toBe(true);
});

/** The Progress screen, open: Strength over 12 weeks. */
function openStrength() {
  const client = new QueryClient();
  setQueryClient(client);
  const observer = new QueryObserver(client, strengthQuery("12w"));
  return { close: observer.subscribe(() => {}), workouts: () => observer.getCurrentResult().data?.workouts };
}

test("a plan change refreshes an open Progress screen", async () => {
  let workouts = 1;
  stubFetch({ "GET /api/v1/progress/strength": () => json({ workouts }) });
  const screen = openStrength();
  await vi.waitFor(() => expect(screen.workouts()).toBe(1));

  workouts = 2;
  await (await planChanged("p1")).asked;

  expect(screen.workouts()).toBe(2);
  screen.close();
});

// Progress was opened just before, and its first answer is still on its way: it is from before.
test.each<[string, () => unknown]>([
  ["a synced workout", () => onSynced()],
  ["a deleted workout", () => onDeleted()],
  ["a plan change", () => planChanged("p1")],
  ["a deleted plan", () => deletePlan("p1")],
  ["a first plan, followed at once", () => createPlan({} as never)],
  ["the sample plan", () => tryReferencePlan()],
  ["changed settings", () => saveSettings({} as never)],
])("an old answer that comes after %s does not count as the new one", async (_, change) => {
  const late = onItsWay({ workouts: 1 });
  let asked = 0;
  stubFetch({
    "GET /api/v1/progress/strength": () => (++asked === 1 ? late.answer() : json({ workouts: 2 })),
    "GET /api/v1/plans": () => json([]),
    "POST /api/v1/plans": () => json({ id: "p1", is_active: false }),
    "POST /api/v1/plans/import": () => json({ id: "p1", is_active: false }),
    "POST /api/v1/plans/p1/activate": () => json({ id: "p1", is_active: true }),
    "DELETE /api/v1/plans/p1": () => new Response(null, { status: 204 }),
    "PUT /api/v1/me/settings": () => json({}),
  });
  const screen = openStrength();
  await late.asked;

  // Not waited for: the change may itself wait for the answers it asks for.
  void change();
  await vi.waitFor(() => expect(screen.workouts()).toBe(2));
  late.arrive();
  await new Promise((resolve) => setTimeout(resolve));

  expect(screen.workouts()).toBe(2);
  screen.close();
});

test("each view asks for its period and lift", async () => {
  const empty = { stacks: [], sessions: [] };
  const fetchMock = vi.fn<typeof fetch>(async () => json(empty));
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  setQueryClient(client);
  expect(await client.fetchQuery(strengthQuery("4w"))).toEqual({ ...empty, period: "4w" });
  await client.fetchQuery(wallQuery("all", "a b"));
  await client.fetchQuery(platesQuery("1y"));
  await client.fetchQuery(exerciseProgressQuery("bench", "12w"));
  await client.fetchQuery(exerciseProgressQuery("bench"));
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/progress/strength?period=4w",
    "/api/v1/progress/wall?period=all&slug=a+b",
    "/api/v1/progress/plates?period=1y",
    "/api/v1/progress/exercises/bench?period=12w",
    "/api/v1/progress/exercises/bench",
  ]);
});

test("a workout deleted here is no longer left out once an answer has it again", async () => {
  await rememberUser(fakeMe);
  stubFetch({
    "GET /api/v1/progress/wall": () => json(wallView({ stacks: [wallStack("2026-12-09", ["squat"])] })),
  });
  const client = new QueryClient();
  setQueryClient(client);
  await (await db()).put("meta", "deleted", "left:w-2026-12-09");
  expect(await deletedByUser()).toEqual(new Set(["w-2026-12-09"]));
  await client.fetchQuery(wallQuery("12w"));
  expect(await deletedByUser()).toEqual(new Set());
});
