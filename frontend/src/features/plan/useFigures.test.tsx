// The copies of the followed plan's workouts that the phone keeps for the gym, refreshed from the
// week: after a change, and never with an answer from before it.
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { ME_KEY, setQueryClient } from "../../api/client";
import { planQuery } from "../../api/queries";
import { cachedPrepared, clearOfflineData, rememberUser } from "../../offline/db";
import { PlanStore } from "../../test/planStore";
import { fakeMe, json, onItsWay } from "../../test/render";
import { benchWorkout, exerciseItem, repsSet } from "../../test/workoutFixtures";
import { updateSet } from "./ops";
import { useFigures } from "./useFigures";
import { usePlanMutation } from "./usePlanMutation";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

beforeEach(async () => {
  await clearOfflineData();
  await rememberUser(fakeMe);
});

/** The prepared workout, told apart by the bench's step. */
const answer = (step_kg: string) => benchWorkout({ step_kg });

function show(followed: boolean, prepares: (() => Response | Promise<Response>)[]) {
  const store = new PlanStore({
    name: "Invented plan",
    notes: "",
    schedule: "weekdays",
    workouts: [
      {
        id: "w-1",
        name: "Monday",
        notes: "",
        weekday: 0,
        sections: [
          { id: "s-1", name: null, items: [exerciseItem("i-1", "bench_press", [repsSet("p1", 90)])] },
        ],
      },
    ],
  });
  const plan = () => ({
    id: PLAN_ID,
    is_active: followed,
    revision_id: store.revisionId,
    followed_since: null,
    workouts_done: 0,
    unseen_agent_changes: [],
    prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
    document: store.document,
  });
  let asked = 0;
  let saving: Promise<void> = Promise.resolve();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, plan());
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.endsWith("/prepare")) return prepares[asked++]!();
    if (init?.method === "PATCH") {
      await saving;
      return store.patch(String(init.body), plan);
    }
    return json(path.endsWith("/revisions") ? [] : plan());
  });
  const hook = renderHook(
    () => {
      const { data } = useQuery({ ...planQuery(PLAN_ID), staleTime: Infinity });
      useFigures(PLAN_ID, data?.document, followed);
      return usePlanMutation(PLAN_ID);
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  return {
    change: (rest_s: number) => hook.result.current.change(() => [updateSet("p1", { rest_s })]),
    asked: () => asked,
    /** Saving waits until the function it gives is called. */
    holdSaving: () => {
      let go!: () => void;
      saving = new Promise((resolve) => (go = resolve));
      return go;
    },
  };
}

const kept = async () => (await cachedPrepared(PLAN_ID, "w-1"))?.items[0]!.step_kg;
const soon = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

test("a change reaches the workouts the phone keeps", async () => {
  const { change } = show(true, [() => json(answer("2.5")), () => json(answer("5"))]);
  await waitFor(async () => expect(await kept()).toBe("2.5"));
  await act(async () => void (await change(60)));
  await waitFor(async () => expect(await kept()).toBe("5"));
});

test("a plan that is not followed keeps nothing on the phone", async () => {
  const { asked } = show(false, [() => json(answer("2.5"))]);
  await waitFor(() => expect(asked()).toBe(1));
  await soon();
  expect(await kept()).toBeUndefined();
});

test("figures that arrive while a change is being saved are not kept", async () => {
  const first = onItsWay(answer("2.5"));
  const second = onItsWay(answer("5"));
  const { change, holdSaving } = show(true, [first.answer, second.answer]);
  await first.asked;
  const save = holdSaving();
  let done!: Promise<unknown> | null;
  act(() => void (done = change(60)));
  first.arrive();
  await soon();
  expect(await kept()).toBeUndefined();
  save();
  await act(async () => void (await done));
  await second.asked;
  await soon();
  expect(await kept()).toBeUndefined();
  second.arrive();
  await waitFor(async () => expect(await kept()).toBe("5"));
});
