import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { ME_KEY, setQueryClient } from "../../api/client";
import { planQuery, type PlanOut } from "../../api/queries";
import { fakeMe, json, stubFetch } from "../../test/render";
import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import { addSet, addSubstitution, editTarget } from "./ops";
import { usePlanMutation } from "./usePlanMutation";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

function plan(revision: string, sets: string[]): PlanOut {
  return {
    id: PLAN_ID,
    is_active: true,
    revision_id: revision,
    followed_since: null,
    workouts_done: 0,
    prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
    document: {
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
            {
              id: "s-1",
              name: null,
              items: [exerciseItem("i-1", "bench_press", sets.map((id) => repsSet(id, 90)))],
            },
          ],
        },
      ],
    },
  };
}

function setup(patchAnswers: Response[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, plan("rev-1", ["p1"]));
  const bodies: { base_revision_id: string; ops: { parent_id?: string; index?: number }[] }[] =
    [];
  let patches = 0;
  const fetchMock = stubFetch({
    // Someone else added a set on another device: the plan is at rev-2 with two sets.
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(plan("rev-2", ["p1", "p-other"])),
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => patchAnswers[patches++]!,
  });
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (init?.method === "PATCH") bodies.push(JSON.parse(String(init.body)));
    return original(input, init);
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  return { client, hook, bodies, fetchMock };
}

const changed = () => json({ error: { code: "plan_changed", detail: null } }, 409);

test("a change is shown at once and replaced by the server's answer", async () => {
  const { client, hook, bodies } = setup([json(plan("rev-2", ["p1", "p-new"]))]);
  let done: Promise<unknown>;
  act(() => {
    done = hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  });
  const cached = () => client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!;
  const sets = () => {
    const item = cached().document.workouts![0]!.sections![0]!.items![0]!;
    return item.type === "exercise" ? item.sets.length : 0;
  };
  expect(sets()).toBe(2); // optimistic
  await act(async () => void (await done));
  expect(bodies[0]!.base_revision_id).toBe("rev-1");
  expect(cached().revision_id).toBe("rev-2");
});

test("409 triggers refetch and a single retry", async () => {
  const { hook, bodies, fetchMock } = setup([changed(), json(plan("rev-3", ["p1", "p-other", "x"]))]);
  await act(async () => {
    await hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  });
  const calls = fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET");
  expect(calls).toEqual(["PATCH", "GET", "PATCH"]);
  // The intent was applied again to the fresh plan: its base, and the set goes after p-other.
  expect(bodies[1]!.base_revision_id).toBe("rev-2");
  expect(bodies[1]!.ops[0]).toMatchObject({ parent_id: "i-1", index: 2 });
  expect(hook.result.current.error).toBeNull();
});

test("a second 409 stops, rolls back and says the plan changed elsewhere", async () => {
  const { client, hook, fetchMock } = setup([changed(), changed()]);
  await act(async () => {
    await hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  });
  const patches = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(patches).toHaveLength(2);
  await waitFor(() =>
    expect(hook.result.current.error).toBe(
      "This plan changed on another device. Reload to see the latest.",
    ),
  );
  // Rolled back to the newest plan the server confirmed.
  expect(client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!.revision_id).toBe("rev-2");
});

test("changes made quickly are sent one at a time, each on the revision before it", async () => {
  const { hook, bodies } = setup([
    json(plan("rev-2", ["p1", "a"])),
    json(plan("rev-3", ["p1", "a", "b"])),
  ]);
  await act(async () => {
    await Promise.all([
      hook.result.current.change((doc) => [addSet(doc, "i-1")]),
      hook.result.current.change((doc) => [addSet(doc, "i-1")]),
    ]);
  });
  expect(bodies.map((b) => b.base_revision_id)).toEqual(["rev-1", "rev-2"]);
});

test("a refetch that lands while a change waits keeps the change on screen", async () => {
  let answer!: (r: Response) => void;
  const { client, hook } = setup([]);
  stubFetch({
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(plan("rev-1", ["p1"])),
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => new Promise<Response>((r) => (answer = r)) as never,
  });
  let done: Promise<unknown>;
  act(() => {
    done = hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  });
  // The plan is fetched again (focus, mount) before the PATCH answers: old data comes back.
  await act(async () => {
    await client.fetchQuery({ ...planQuery(PLAN_ID), staleTime: 0 });
  });
  const item = client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!.document.workouts![0]!
    .sections![0]!.items![0]!;
  expect(item.type === "exercise" && item.sets.length).toBe(2);
  await act(async () => {
    answer(json(plan("rev-2", ["p1", "p-new"])));
    await done;
  });
});

test("on a 409 re-apply, a substitution added by another device survives", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, plan("rev-1", ["p1"]));
  const theirs = plan("rev-2", ["p1"]);
  theirs.document.substitutions = [{ avoid: "Dips", use: "push_up", reason: "Shoulder" }];
  const bodies: { ops: { fields?: { substitutions?: { avoid: string }[] } }[] }[] = [];
  let patches = 0;
  const fetchMock = stubFetch({
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(theirs),
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () =>
      patches++ === 0 ? changed() : json(plan("rev-3", ["p1"])),
  });
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (init?.method === "PATCH") bodies.push(JSON.parse(String(init.body)));
    return original(input, init);
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  await act(async () => {
    await hook.result.current.change((doc) =>
      addSubstitution(doc, { avoid: "Lunges", use: "leg_press", reason: "Knees" }),
    );
  });
  const sent = bodies[1]!.ops[0]!.fields!.substitutions!.map((s) => s.avoid);
  expect(sent).toEqual(["Dips", "Lunges"]);
});

test("undo waits for changes still being sent, then becomes the confirmed plan", async () => {
  let answer!: (r: Response) => void;
  const { client, hook } = setup([]);
  const order: string[] = [];
  stubFetch({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => {
      order.push("PATCH");
      return new Promise<Response>((r) => (answer = r)) as never;
    },
    [`POST /api/v1/plans/${PLAN_ID}/revisions/rev-1/undo`]: () => {
      order.push("UNDO");
      return json(plan("rev-4", ["p1"]));
    },
    [`GET /api/v1/plans/${PLAN_ID}/revisions`]: () => json([]),
    "GET /api/v1/today": () =>
      json({
        plan_id: null,
        workouts: [],
        week: [],
        next: null,
        done_this_week: 0,
        done_sessions: [],
        rotated_from: null,
        active_session_id: null,
      }),
  });
  let changeDone: Promise<unknown>, undoDone: Promise<unknown>;
  act(() => {
    changeDone = hook.result.current.change((doc) => [addSet(doc, "i-1")]);
    undoDone = hook.result.current.undo("rev-1", "only_this");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(order).toEqual(["PATCH"]);
  await act(async () => {
    answer(json(plan("rev-2", ["p1", "p-new"])));
    await changeDone;
    await undoDone;
  });
  expect(order).toEqual(["PATCH", "UNDO"]);
  expect(client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!.revision_id).toBe("rev-4");
});

test("on a 409 re-apply, a max changed by another device survives this device's min edit", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, plan("rev-1", ["p1"])); // reps 8–10
  const theirs = plan("rev-2", ["p1"]);
  const theirSet = theirs.document.workouts![0]!.sections![0]!.items![0]! as { sets: { target: unknown }[] };
  theirSet.sets[0]!.target = { kind: "reps", min: 8, max: 15 };
  const bodies: { ops: { fields?: { target?: unknown } }[] }[] = [];
  let patches = 0;
  const fetchMock = stubFetch({
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(theirs),
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () =>
      patches++ === 0 ? changed() : json(plan("rev-3", ["p1"])),
  });
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (init?.method === "PATCH") bodies.push(JSON.parse(String(init.body)));
    return original(input, init);
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  await act(async () => {
    await hook.result.current.change((doc) => editTarget(doc, "p1", { kind: "reps", fields: { min: 6 } }));
  });
  expect(bodies[1]!.ops[0]!.fields!.target).toEqual({ kind: "reps", min: 6, max: 15 });
});
