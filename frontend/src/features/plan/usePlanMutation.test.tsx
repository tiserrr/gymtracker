import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { ME_KEY, setQueryClient, signedInAs } from "../../api/client";
import { boardQuery, planQuery, type PlanOut, prepareQuery, signOut, todayQuery } from "../../api/queries";
import { fakeMe, json, onItsWay, stubFetch } from "../../test/render";
import { PlanStore, refused } from "../../test/planStore";
import { boardAnswer, todayAnswer } from "../../test/todayFixtures";
import { benchWorkout, exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  addExercise,
  addSet,
  addSubstitution,
  editTarget,
  findItem,
  move,
  moveItem,
  pairAsSuperset,
  type PlanItem,
  removeEntity,
  updateSet,
} from "./ops";
import { planSettled, usePlanMutation } from "./usePlanMutation";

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
  let done: Promise<unknown> | null;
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
  let done: Promise<unknown> | null;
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
  let changeDone: Promise<unknown> | null, undoDone: Promise<unknown>;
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

// ---- What a changed plan makes out of date: prepared workouts, the board, Today -------------

/** A plan with a workout's figures on screen; `prepares` counts how often they were asked for. */
function withFigures(answers: Record<string, () => Response | Promise<Response>>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, plan("rev-1", ["p1"]));
  const log: string[] = [];
  const logged = Object.fromEntries(
    Object.entries({
      "POST /api/v1/workouts/prepare": () => json(benchWorkout()),
      [`GET /api/v1/plans/${PLAN_ID}/revisions`]: () => json([]),
      ...answers,
    }).map(([key, answer]) => [
      key,
      () => {
        log.push(key.split(" ")[0] + " " + key.split("/").at(-1)!);
        return answer();
      },
    ]),
  );
  stubFetch(logged);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      useQuery(prepareQuery(PLAN_ID, "w-1"));
      return usePlanMutation(PLAN_ID);
    },
    { wrapper },
  );
  const prepares = () => log.filter((line) => line === "POST prepare").length;
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  return { client, hook, log, prepares, stale };
}

const board = boardQuery(null).queryKey;

test("a burst of changes asks for the figures once more, after the last save", async () => {
  let revision = 1;
  const { client, hook, log, prepares, stale } = withFigures({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => json(plan(`rev-${++revision}`, ["p1", "p2"])),
  });
  client.setQueryData(board, boardAnswer());
  client.setQueryData(todayQuery.queryKey, todayAnswer());
  await waitFor(() => expect(prepares()).toBe(1));
  await act(async () => {
    const { change } = hook.result.current;
    await Promise.all([1, 2, 3].map(() => change((doc) => [addSet(doc, "i-1")])));
  });
  await waitFor(() => expect(prepares()).toBe(2));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(prepares()).toBe(2);
  expect(log.lastIndexOf(`PATCH ${PLAN_ID}`)).toBeLessThan(log.lastIndexOf("POST prepare"));
  expect(stale(board)).toBe(true);
  expect(stale(todayQuery.queryKey)).toBe(true);
});

test("an undo makes the figures out of date too", async () => {
  const { client, hook, prepares, stale } = withFigures({
    [`POST /api/v1/plans/${PLAN_ID}/revisions/rev-1/undo`]: () => json(plan("rev-2", ["p1"])),
  });
  client.setQueryData(board, boardAnswer());
  await waitFor(() => expect(prepares()).toBe(1));
  await act(async () => void (await hook.result.current.undo("rev-1", "only_this")));
  await waitFor(() => expect(prepares()).toBe(2));
  expect(stale(board)).toBe(true);
});

test("a change that was not saved leaves the figures; one saved before it does not", async () => {
  let patches = 0;
  const failed = () => json({ error: { code: "internal", detail: null } }, 500);
  const { hook, prepares } = withFigures({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () =>
      [failed, () => json(plan("rev-2", ["p1", "p2"])), failed][patches++]!(),
  });
  await waitFor(() => expect(prepares()).toBe(1));
  const add = () => hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  await act(async () => void (await add()));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(prepares()).toBe(1);
  await act(async () => void (await Promise.all([add(), add()])));
  await waitFor(() => expect(prepares()).toBe(2));
});

test("figures asked for before a change and answered after it do not count as new", async () => {
  const late = onItsWay(benchWorkout());
  let asked = 0;
  const { client, hook, prepares, stale } = withFigures({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => json(plan("rev-2", ["p1", "p2"])),
    "POST /api/v1/workouts/prepare": () =>
      ++asked === 2 ? late.answer() : json(benchWorkout()),
  });
  await waitFor(() => expect(prepares()).toBe(1));
  // Another workout's figures, asked for ahead by Today: nothing on this screen shows them.
  const other = prepareQuery(PLAN_ID, "w-2");
  const ahead = client.fetchQuery(other).catch(() => undefined);
  await late.asked;
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "i-1")])));
  await act(async () => {
    late.arrive();
    await ahead;
  });
  expect(client.getQueryData(other.queryKey) === undefined || stale(other.queryKey)).toBe(true);
});

test("first figures still on their way when the plan changes are asked for again", async () => {
  const late = onItsWay(benchWorkout());
  const fresh = benchWorkout();
  fresh.items[0]!.item_id = "after-the-change";
  let asked = 0;
  const { client, hook, prepares } = withFigures({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () => json(plan("rev-2", ["p1", "p2"])),
    "POST /api/v1/workouts/prepare": () => (++asked === 1 ? late.answer() : json(fresh)),
  });
  await late.asked;
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "i-1")])));
  await waitFor(() => expect(prepares()).toBe(2));
  await act(async () => {
    late.arrive();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const shown = client.getQueryData(prepareQuery(PLAN_ID, "w-1").queryKey);
  expect(shown?.items[0]!.item_id).toBe("after-the-change");
});

// ---- The queue keeps what was meant, not the ops it came to ---------------------------------

/** The plan's one section with `items`, on a server that refuses a change made on an old plan. */
function withStore(items: PlanItem[]) {
  const document = plan("rev-1", []).document;
  document.workouts![0]!.sections![0]!.items = items;
  const store = new PlanStore(document);
  const answer = () => ({ ...plan(store.revisionId, []), document: store.document });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(client);
  client.setQueryData(ME_KEY, fakeMe);
  client.setQueryData(planQuery(PLAN_ID).queryKey, answer());
  /** Taken in turn instead of saving; null saves. */
  const instead: (Response | null)[] = [];
  const undoes: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (init?.method === "PATCH")
      return instead.shift() ?? store.patch(String(init.body), answer);
    if (path.endsWith("/undo")) {
      undoes.push(path.split("/").at(-2)!);
      return store.undo(undoes.at(-1)!, answer);
    }
    return json(path.endsWith("/revisions") ? [] : answer());
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  const cached = () => client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!.document;
  return { store, hook, instead, cached, client };
}

const lift = (id: string, kg = "50.000") =>
  exerciseItem(id, "bench_press", [repsSet(`${id}-1`, 90, { weight_kg: kg })]);
const order = (document: PlanOut["document"]) =>
  document.workouts![0]!.sections![0]!.items!.map((item) => item.id);
const setsOf = (document: PlanOut["document"], id: string) => {
  const item = findItem(document, id)?.item;
  return item?.type === "exercise" ? item.sets : [];
};
const ELSEWHERE = "This plan changed on another device. Reload to see the latest.";

test("two quick moves up on a plan changed elsewhere move two places, not three", async () => {
  const { store, hook, cached } = withStore([lift("a"), lift("b"), lift("c"), lift("me")]);
  store.change([addExercise("s-1", "leg_press", 0, "theirs")]);
  await act(async () => {
    const up = () => hook.result.current.change((doc) => moveItem(doc, "me", -1));
    await Promise.all([up(), up()]);
  });
  expect(order(store.document)).toEqual(["theirs", "a", "me", "b", "c"]);
  expect(order(cached())).toEqual(order(store.document));
});

test("a superset made behind other changes takes the weight set on another device", async () => {
  const { store, hook } = withStore([lift("a"), lift("b")]);
  store.change([updateSet("b-1", { weight_kg: "99.000" })]);
  await act(async () => {
    const { change } = hook.result.current;
    await Promise.all([
      change(() => [updateSet("a-1", { rest_s: 105 })]),
      change(() => [updateSet("a-1", { rest_s: 120 })]),
      change((doc) => pairAsSuperset(doc, "a", { group: "g", members: ["m1", "m2"] })),
    ]);
  });
  const group = findItem(store.document, "g")!.item;
  expect(group).toMatchObject({
    rest_after_round_s: 120,
    members: [{ weight_kg: "50.000" }, { weight_kg: "99.000" }],
  });
});

test("after a failed change, those behind it are worked out from the plan without it", async () => {
  const { store, hook, instead, cached } = withStore([lift("a"), lift("b"), lift("me")]);
  instead.push(refused("internal", 500));
  let results: unknown[] = [];
  await act(async () => {
    const { change } = hook.result.current;
    results = await Promise.all([
      change(() => [addExercise("s-1", "leg_press", 0, "new")]),
      change((doc) => [addSet(doc, "new")]), // its exercise was never saved
      change((doc) => moveItem(doc, "me", -1)),
    ]);
  });
  expect(results.map((saved) => saved !== null)).toEqual([false, false, true]);
  expect(order(store.document)).toEqual(["a", "me", "b"]);
  expect(order(cached())).toEqual(["a", "me", "b"]);
  // The first reason is the true one.
  expect(hook.result.current.error).toBe("That change was not saved. Reload, then try again.");
});

test("changes made behind an undo are worked out from the plan it gave", async () => {
  const { store, hook, cached } = withStore([lift("a"), lift("b")]);
  const shown: number[] = [];
  await act(async () => {
    const { change, undo } = hook.result.current;
    const saved = await change((doc) => [addSet(doc, "a")]);
    const undone = undo(saved!.revision_id, "only_this").then(() =>
      shown.push(setsOf(cached(), "a").length),
    );
    const after = change((doc) => [addSet(doc, "a")]);
    shown.push(setsOf(cached(), "a").length);
    await undone;
    await after;
  });
  expect(store.sent.at(-1)![0]).toMatchObject({ op: "insert", index: 1 });
  expect(setsOf(store.document, "a")).toHaveLength(2);
  // The change still waiting stayed on the screen when the undo answered.
  expect(shown).toEqual([3, 2]);
});

test("a change that finds nothing to do on the newest plan is not saved, and says why", async () => {
  const { store, hook } = withStore([lift("a"), lift("me")]);
  store.change([move("me", "s-1", 0)]);
  const revision = store.revision;
  let saved: unknown;
  await act(async () => {
    saved = await hook.result.current.change((doc) => moveItem(doc, "me", -1));
  });
  expect(saved).toBeNull();
  expect(store.revision).toBe(revision);
  expect(hook.result.current.error).toBe(ELSEWHERE);
});

test("a change to something removed elsewhere is dropped, and the one behind it goes", async () => {
  const { store, hook } = withStore([lift("a"), lift("b")]);
  store.change([removeEntity("a")]);
  let results: unknown[] = [];
  await act(async () => {
    const { change } = hook.result.current;
    results = await Promise.all([
      change((doc) => [addSet(doc, "a")]),
      change((doc) => [addSet(doc, "b")]),
    ]);
  });
  expect(results[0]).toBeNull();
  expect(setsOf(store.document, "b")).toHaveLength(2);
  expect(hook.result.current.error).toBe(ELSEWHERE);
});

test("what a change adds keeps its id when it is worked out again", async () => {
  const { store, hook, cached } = withStore([lift("a")]);
  store.change([updateSet("a-1", { rest_s: 30 })]);
  let id: string | undefined;
  await act(async () => {
    const done = hook.result.current.change((doc) => [addSet(doc, "a")]);
    id = setsOf(cached(), "a")[1]!.id;
    await done;
  });
  expect(setsOf(store.document, "a").map((set) => set.id)).toEqual(["a-1", id]);
  expect(setsOf(store.document, "a")[1]!.rest_s).toBe(30); // like the last one as it is now
});

test("an answer about the plan from before a save does not replace the saved one", async () => {
  const { store, hook, cached, client } = withStore([lift("a")]);
  const old = onItsWay({ ...plan("rev-1", []), document: store.document });
  const real = fetch;
  let gets = 0;
  await act(async () => {
    const done = hook.result.current.change((doc) => [addSet(doc, "a")]);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method !== "PATCH" && String(input).endsWith(PLAN_ID) && gets++ === 0
        ? old.answer()
        : real(input, init),
    );
    const reading = client.fetchQuery({ ...planQuery(PLAN_ID), staleTime: 0 }).catch(() => null);
    await done;
    old.arrive();
    await reading;
    await planSettled(client, PLAN_ID);
  });
  expect(gets).toBe(1);
  expect(setsOf(cached(), "a")).toHaveLength(2);
});

test("a change answered after signing out leaves nothing of that plan behind", async () => {
  const { client, hook, fetchMock } = setup([]);
  const slow = onItsWay(plan("rev-2", ["p1", "p-new"]));
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (init?.method === "PATCH") return slow.answer();
    if (String(input).endsWith("/auth/logout")) return new Response(null, { status: 204 });
    return original(input, init);
  });
  let done: Promise<unknown> | null;
  act(() => {
    done = hook.result.current.change((doc) => [addSet(doc, "i-1")]);
  });
  await slow.asked;

  await act(async () => {
    await signOut();
    await signedInAs({ ...fakeMe, id: "00000000-0000-4000-8000-000000000002" });
  });
  await act(async () => {
    slow.arrive();
    await done;
  });

  expect(client.getQueryData(planQuery(PLAN_ID).queryKey)).toBeUndefined();
});
