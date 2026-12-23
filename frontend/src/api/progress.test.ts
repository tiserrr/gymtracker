import { QueryClient } from "@tanstack/react-query";

import { json, stubFetch } from "../test/render";
import { setQueryClient } from "./client";
import { exerciseProgressQuery, platesQuery, strengthQuery, wallQuery } from "./progress";
import { activatePlan, createPlan, deletePlan, planChanged } from "./queries";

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

test("each view asks for its period and lift", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => json({}));
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  setQueryClient(client);
  expect(await client.fetchQuery(strengthQuery("4w"))).toEqual({ period: "4w" });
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
