import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { ME_KEY, setQueryClient, signedInAs } from "../../api/client";
import { forgetPlanQueues } from "../../api/planQueues";
import { boardQuery, planQuery, type PlanOut, prepareQuery, signOut, todayQuery } from "../../api/queries";
import { fakeMe, json, onItsWay, stubFetch } from "../../test/render";
import { PlanStore, refused } from "../../test/planStore";
import { boardAnswer, todayAnswer } from "../../test/todayFixtures";
import { benchWorkout, exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  addExercise,
  addSet,
  addSubstitution,
  applyOps,
  editTarget,
  findItem,
  move,
  moveItem,
  pairAsSuperset,
  type PlanItem,
  removeEntity,
  updateSet,
} from "./ops";
import { ANSWER_LOST, planSettled, usePlanMutation } from "./usePlanMutation";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

function plan(revision: string, sets: string[]): PlanOut {
  return {
    id: PLAN_ID,
    is_active: true,
    revision_id: revision,
    followed_since: null,
    workouts_done: 0,
    unseen_agent_changes: [],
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

type Signal = "through" | "never arrives" | "answer lost" | "answer cut off";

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
  /** What happens to each request that would change the plan, in turn; "through" after them. */
  const signal: Signal[] = [];
  /** No signal at all: nothing gets through until it is set back. */
  const phone = { signal: true };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!phone.signal) throw new TypeError("Failed to fetch");
    const now = (init?.method ?? "GET") === "GET" ? "through" : (signal.shift() ?? "through");
    if (now === "never arrives") throw new TypeError("Failed to fetch");
    const answered = await atServer(input, init);
    if (now === "answer lost") throw new TypeError("Failed to fetch");
    return now === "answer cut off" ? new Response('{"id": "0000') : answered;
  });
  const atServer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (init?.method === "PATCH")
      return instead.shift() ?? store.patch(String(init.body), answer);
    if (path.endsWith("/auth/me")) return json({ ...fakeMe, csrf_token: "new-token" });
    if (path.endsWith("/undo")) {
      undoes.push(path.split("/").at(-2)!);
      return store.undo(undoes.at(-1)!, answer, String(init?.body));
    }
    return json(path.endsWith("/revisions") ? store.made.map((id) => ({ id })) : answer());
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  const cached = () => client.getQueryData<PlanOut>(planQuery(PLAN_ID).queryKey)!.document;
  return { store, hook, instead, signal, phone, cached, client };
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

// ---- Lost answers: nothing is called saved or not saved before it is known -------------------

const UNKNOWN = /it is not known yet whether your latest change was saved/;
const backOnline = () => act(async () => void window.dispatchEvent(new Event("online")));
/** The browser knows that it has no network, so nothing leaves the phone. */
const browserOffline = () =>
  vi.stubGlobal("navigator", Object.create(navigator, { onLine: { value: false } }));

const eachKind: [string, (doc: PlanOut["document"]) => ReturnType<typeof moveItem>][] = [
  ["one more set", (doc) => [addSet(doc, "a")]],
  ["a new weight", () => [updateSet("a-1", { weight_kg: "70.000" })]],
  ["a removal", () => [removeEntity("a")]],
  ["a move", (doc) => moveItem(doc, "a", 1)],
  ["a new exercise", () => [addExercise("s-1", "leg_press", 0, "new")]],
];

test.each(eachKind)("%s that was saved, its answer lost, counts as saved", async (_, intent) => {
  for (const lost of ["answer lost", "answer cut off"] as const) {
    const { store, hook, signal, cached } = withStore([lift("a"), lift("b"), lift("c")]);
    const wanted = applyOps(store.document, intent(store.document));
    signal.push(lost);
    let saved: PlanOut | null = null;
    await act(async () => void (saved = await hook.result.current.change(intent)));
    const without = (document: PlanOut["document"]) =>
      JSON.parse(JSON.stringify(document).replace(/"[0-9a-f-]{36}"/g, '"new"')) as unknown;
    expect(store.revision).toBe(2);
    expect(without(store.document)).toEqual(without(wanted));
    expect(cached()).toEqual(store.document);
    expect(saved!.revision_id).toBe(store.revisionId);
    expect(hook.result.current.error).toBeNull();
    hook.unmount();
  }
});

test("a change that did not arrive is sent again by itself and made once", async () => {
  const { store, hook, signal } = withStore([lift("a")]);
  signal.push("never arrives");
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(setsOf(store.document, "a")).toHaveLength(2);
  expect(hook.result.current.error).toBeNull();
});

test("saved with a lost answer, and changed on another device since: saved, and Undo is about ours", async () => {
  const { store, hook, signal, cached } = withStore([lift("a"), lift("b")]);
  signal.push("answer lost", "never arrives");
  let saved: PlanOut | null = null;
  act(() => {
    void hook.result.current.change((doc) => [addSet(doc, "a")])!.then((plan) => (saved = plan));
  });
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  const ours = store.revisionId;
  store.change([updateSet("b-1", { weight_kg: "99.000" })]);
  await backOnline();
  await waitFor(() => expect(saved).not.toBeNull());
  expect(saved!.revision_id).toBe(ours);
  expect(setsOf(store.document, "a")).toHaveLength(2);
  expect(cached()).toEqual(store.document);
  expect(store.revision).toBe(3);
});

test("not saved, and the plan changed on another device: a new revision is not taken for ours", async () => {
  const { store, hook, signal, cached } = withStore([lift("a"), lift("b")]);
  signal.push("never arrives");
  store.change([removeEntity("a")]);
  let saved: unknown;
  await act(async () => {
    saved = await hook.result.current.change((doc) => [addSet(doc, "a")]);
  });
  expect(saved).toBeNull();
  expect(hook.result.current.error).toBe(ELSEWHERE);
  expect(order(cached())).toEqual(["b"]);
});

test("refused when it is sent again, a change is not saved and can be made again", async () => {
  const { store, hook, signal, instead } = withStore([lift("a")]);
  signal.push("never arrives");
  instead.push(refused("invalid_fields", 422));
  const add = () => hook.result.current.change((doc) => [addSet(doc, "a")]);
  await act(async () => void (await add()));
  expect(hook.result.current.error).toBe("That change was not saved. Reload, then try again.");
  await act(async () => void (await add()));
  expect(setsOf(store.document, "a")).toHaveLength(2);
  expect(hook.result.current.error).toBeNull();
});

test("a server that has no time to look does not make a lost answer a failure", async () => {
  const { store, hook, signal, instead } = withStore([lift("a")]);
  signal.push("answer lost");
  instead.push(null, refused("rate_limited", 429));
  act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  await backOnline();
  await waitFor(() => expect(hook.result.current.error).toBeNull());
  expect(setsOf(store.document, "a")).toHaveLength(2);
});

test.each(["answer lost", "never arrives"] as const)(
  "without signal (%s) nothing is claimed; it stays, and is known once there is signal",
  async (first) => {
    const { store, hook, signal, cached } = withStore([lift("a")]);
    signal.push(first, "never arrives");
    let saved: unknown = "not known";
    act(() => {
      void hook.result.current.change((doc) => [addSet(doc, "a")])!.then((plan) => (saved = plan));
    });
    await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
    expect(setsOf(cached(), "a")).toHaveLength(2);
    expect(saved).toBe("not known");
    act(() => hook.result.current.dismissError());
    expect(hook.result.current.error).toMatch(UNKNOWN);

    signal.push("never arrives"); // the browser says "online" too early
    await backOnline();
    expect(hook.result.current.error).toMatch(UNKNOWN);

    await backOnline();
    await waitFor(() => expect(hook.result.current.error).toBeNull());
    expect(setsOf(store.document, "a")).toHaveLength(2);
    expect(saved).toMatchObject({ revision_id: store.revisionId });
    const sent = store.sent.length;
    await backOnline(); // nothing left to ask
    expect(store.sent).toHaveLength(sent);
  },
);

test("the plan read again finds out, and does not show the change twice meanwhile", async () => {
  const { store, hook, signal, cached, client } = withStore([lift("a"), lift("b"), lift("me")]);
  signal.push("answer lost", "never arrives");
  act(() => void hook.result.current.change((doc) => moveItem(doc, "me", -1)));
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  const shown: string[][] = [];
  const stop = client.getQueryCache().subscribe(() => shown.push(order(cached())));
  await act(async () => void (await client.fetchQuery({ ...planQuery(PLAN_ID), staleTime: 0 })));
  await waitFor(() => expect(hook.result.current.error).toBeNull());
  stop();
  expect(order(store.document)).toEqual(["a", "me", "b"]);
  expect(shown.filter((now) => now.join() !== "a,me,b")).toEqual([]);
});

test("the next change waits until the one before it is known, and keeps its order", async () => {
  const { store, hook, phone, cached } = withStore([lift("a"), lift("b"), lift("me")]);
  phone.signal = false;
  const up = () => hook.result.current.change((doc) => moveItem(doc, "me", -1));
  let results: Promise<unknown>[] = [];
  act(() => void (results = [up()!]));
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  await act(async () => void results.push(up()!));
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  expect(order(cached())).toEqual(["me", "a", "b"]);
  expect(store.sent).toHaveLength(0);

  phone.signal = true;
  await act(async () => {
    results.push(hook.result.current.change((doc) => [addSet(doc, "me")])!);
    await Promise.all(results);
  });
  expect(order(store.document)).toEqual(["me", "a", "b"]);
  expect(setsOf(store.document, "me")).toHaveLength(2);
  expect(store.revision).toBe(4);
  expect(hook.result.current.error).toBeNull();
});

test("doing it again on purpose after a lost answer makes a second one", async () => {
  const { store, hook, signal } = withStore([lift("a")]);
  signal.push("answer lost");
  const add = () => hook.result.current.change((doc) => [addSet(doc, "a")]);
  await act(async () => void (await add()));
  await act(async () => void (await add()));
  expect(setsOf(store.document, "a")).toHaveLength(3);
});

test("a change the browser never sent is not saved, and says so at once", async () => {
  const { store, hook, phone, cached } = withStore([lift("a")]);
  browserOffline();
  phone.signal = false;
  let saved: unknown;
  await act(async () => {
    saved = await hook.result.current.change((doc) => [addSet(doc, "a")]);
  });
  expect(saved).toBeNull();
  expect(hook.result.current.error).toMatch(/^That change was not saved: no connection/);
  expect(setsOf(cached(), "a")).toHaveLength(1);
  phone.signal = true;
  await backOnline();
  expect(store.sent).toHaveLength(0);
});

test("starting a workout does not wait for signal", async () => {
  const { hook, phone, client } = withStore([lift("a")]);
  phone.signal = false;
  act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
  await act(async () => planSettled(client, PLAN_ID)); // resolves
  expect(hook.result.current.error).toMatch(UNKNOWN);
});

test("known after the screen was left, and said on the one opened since", async () => {
  const { store, hook, phone, client } = withStore([lift("a")]);
  phone.signal = false;
  act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
  await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
  hook.unmount();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const later = renderHook(() => usePlanMutation(PLAN_ID), { wrapper });
  expect(later.result.current.error).toMatch(UNKNOWN);
  store.change([removeEntity("a")]);
  phone.signal = true;
  await backOnline();
  await waitFor(() => expect(later.result.current.error).toBe(ELSEWHERE));
});

test("a lost answer makes the figures out of date once it is known to be saved", async () => {
  let patches = 0;
  const { prepares, hook } = withFigures({
    [`PATCH /api/v1/plans/${PLAN_ID}`]: () =>
      patches++ === 0
        ? Promise.reject(new TypeError("Failed to fetch"))
        : json(plan("rev-2", ["p1", "p2"])),
  });
  await waitFor(() => expect(prepares()).toBe(1));
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "i-1")])));
  await waitFor(() => expect(prepares()).toBe(2));
});

test.each(["while it is sent again", "when signal comes back"])(
  "after signing out nothing of the last user is sent (%s)",
  async (when) => {
    const { store, hook, phone, client } = withStore([lift("a")]);
    phone.signal = false;
    let saved: unknown = "not known";
    const change = () =>
      void hook.result.current.change((doc) => [addSet(doc, "a")])!.then((plan) => (saved = plan));
    const signedOut = () => forgetPlanQueues(client); // what signing out does with them
    if (when === "while it is sent again") {
      const real = fetch;
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        signedOut();
        phone.signal = true;
        vi.stubGlobal("fetch", real);
        return Promise.reject(new TypeError(`Failed to fetch ${String(input)} ${init?.method}`));
      });
      await act(async () => change());
    } else {
      act(change);
      await waitFor(() => expect(hook.result.current.error).toMatch(UNKNOWN));
      signedOut();
      phone.signal = true;
      await backOnline();
    }
    await waitFor(() => expect(saved).toBeNull());
    expect(store.sent).toHaveLength(0);
    await waitFor(() => expect(hook.result.current.error).toBeNull());
  },
);

test("an undo whose answer was lost is done once and counts as done", async () => {
  const { store, hook, signal, cached } = withStore([lift("a")]);
  await act(async () => {
    const saved = await hook.result.current.change((doc) => [addSet(doc, "a")]);
    signal.push("answer lost");
    await hook.result.current.undo(saved!.revision_id, "only_this");
  });
  expect(store.revision).toBe(3);
  expect(setsOf(cached(), "a")).toHaveLength(1);
});

test("an undo without any answer says that it is not known; one never sent says so", async () => {
  const { hook, signal, phone } = withStore([lift("a")]);
  const undo = (id: string) => hook.result.current.undo(id, "only_this").catch((e: unknown) => e);
  let saved!: PlanOut;
  await act(async () => {
    saved = (await hook.result.current.change((doc) => [addSet(doc, "a")]))!;
  });
  signal.push("answer lost", "never arrives");
  let failed: unknown;
  await act(async () => void (failed = await undo(saved.revision_id)));
  expect(failed).toMatchObject({ code: ANSWER_LOST });

  phone.signal = false;
  act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
  // Behind a change that is not known yet, it is not asked for.
  await act(async () => void (failed = await undo(saved.revision_id)));
  expect(failed).toMatchObject({ code: "network" });
});

// ---- Asking again by itself, and whoever reads the plan --------------------------------------

/** The machine's own, also where a test holds the clock. */
const machine = performance;

/**
 * Waits for what real promises (requests, IndexedDB) lead to. Not `waitFor`, which waits by
 * `setTimeout`: the clock of the tests below stands still. The clock is not moved here.
 */
async function until(check: () => void) {
  const end = machine.now() + 4000;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (machine.now() > end) throw error;
    }
    await act(async () => new Promise((resolve) => setImmediate(resolve)));
  }
}

/** An answer that never comes, given up as the browser does: when the request's time is over. */
const noAnswer = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    const over = () => reject(new DOMException("", "TimeoutError"));
    if (init?.signal?.aborted) over();
    init?.signal?.addEventListener("abort", over);
  });

/** From now on requests `which` picks get no answer; `asked` counts them. */
function hang(which: (path: string, method: string) => boolean) {
  const real = fetch;
  const hung = { asked: 0, letGo: () => void vi.stubGlobal("fetch", real) };
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const picked = which(String(input), init?.method ?? "GET");
    if (picked) hung.asked += 1;
    else if (!init?.signal?.aborted) return real(input, init); // one out of time is not sent
    return noAnswer(init);
  });
  return hung;
}

/** A set added to "a" on a phone whose first two tries came to nothing. */
async function unknownChange(first: Signal = "never arrives") {
  const shown = withStore([lift("a"), lift("b")]);
  shown.signal.push(first, "never arrives");
  const add = () => shown.hook.result.current.change((doc) => [addSet(doc, "a")]);
  const became: { saved?: PlanOut | null } = {};
  act(() => void add()!.then((plan) => (became.saved = plan)));
  await act(async () => planSettled(shown.client, PLAN_ID)); // the pause begins now
  await until(() => expect(shown.hook.result.current.error).toMatch(UNKNOWN));
  return { ...shown, add, became };
}
/** What an answer goes through has a turn of its own for each step. */
async function turns(count: number) {
  for (let turn = 0; turn < count; turn++)
    await act(async () => new Promise((resolve) => setImmediate(resolve)));
}
const readPlan = (client: QueryClient) =>
  act(async () => void (await client.fetchQuery({ ...planQuery(PLAN_ID), staleTime: 0 })));
const returnToApp = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));

test("the plan read with no screen of it open shows the change, and sends it", async () => {
  const { store, hook, client, cached, signal } = await unknownChange();
  hook.unmount(); // to Today, which reads the plan
  signal.push("never arrives"); // and its check comes to nothing
  await readPlan(client);
  expect(setsOf(cached(), "a")).toHaveLength(2);
  await waitFor(() => expect(signal).toHaveLength(0));
  expect(setsOf(store.document, "a")).toHaveLength(1);
  await readPlan(client);
  await waitFor(() => expect(setsOf(store.document, "a")).toHaveLength(2));
  expect(setsOf(cached(), "a")).toHaveLength(2);
});

describe("with a clock", () => {
  // Only `setTimeout`, the time limits and the time passed (`performance.now`) stand still, and move
  // by hand: requests and IndexedDB take the real time they take, which must not decide anything.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(), ms);
      return limit.signal;
    });
  });
  afterEach(() => {
    vi.mocked(AbortSignal.timeout).mockRestore();
    vi.useRealTimers();
  });
  /** Move the clock, without waiting for what that starts. */
  const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  /** Move the clock second by second; a try that starts is over before the clock moves on. */
  const wait = async (client: QueryClient, ms: number) => {
    for (let passed = 0; passed < ms; passed += 1000) {
      await tick(1000);
      await act(async () => planSettled(client, PLAN_ID));
    }
  };

  test("it asks again by itself, less and less often, until it is known", async () => {
    const { store, phone, hook, client } = await unknownChange();
    phone.signal = false;
    const calls = vi.fn(fetch);
    vi.stubGlobal("fetch", calls);
    const tries: number[] = [];
    for (let second = 1; second <= 200; second++) {
      await wait(client, 1000);
      if (calls.mock.calls.length > tries.length) tries.push(second);
    }
    expect(tries).toEqual([5, 15, 35, 75, 135, 195]); // pauses of 5, 10, 20, 40, 60, 60
    phone.signal = true;
    await wait(client, 61_000);
    expect(hook.result.current.error).toBeNull();
    expect(setsOf(store.document, "a")).toHaveLength(2);
    const asked = calls.mock.calls.length;
    await wait(client, 200_000);
    expect(calls.mock.calls).toHaveLength(asked);
  });

  test("not while the app is in the background, and at once on the way back", async () => {
    const { store, hook, client } = await unknownChange();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      await returnToApp(); // it goes away
      await wait(client, 200_000);
      expect(store.sent).toHaveLength(0);
    } finally {
      hidden.mockRestore();
    }
    await returnToApp();
    await until(() => expect(hook.result.current.error).toBeNull());
    expect(setsOf(store.document, "a")).toHaveLength(2);
  });

  test("signing out stops it, and nothing of it is left", async () => {
    const { store, client, became, hook } = await unknownChange();
    await act(async () => forgetPlanQueues(client));
    await until(() => expect(became.saved).toBeNull());
    expect(hook.result.current.error).toBeNull();
    await wait(client, 200_000);
    await returnToApp();
    await backOnline();
    expect(store.sent).toHaveLength(0);
  });

  test.each([
    [403, "csrf_failed"],
    [500, "internal"],
  ])("a server that goes on refusing (%i) does not hold what comes after", async (status, code) => {
    const { store, hook, add, instead, became, client } = await unknownChange();
    instead.push(...[1, 2, 3].map(() => refused(code, status)));
    let after: unknown;
    await act(async () => void add()!.then((plan) => (after = plan)));
    expect(became.saved).toBeUndefined(); // one refusal says nothing about the one before it
    await wait(client, 40_000);
    expect(became.saved).toBeNull();
    expect(after).toMatchObject({ revision_id: store.revisionId });
    expect(setsOf(store.document, "a")).toHaveLength(2);
    expect(hook.result.current.error).toBe("That change was not saved. Reload, then try again.");
  });

  /**
   * The server refuses the token this phone has (another tab got a new one); `/auth/me` gives the
   * new one once it is let go. `tokens`: that of each try after the lost answers.
   */
  async function oldToken() {
    const shown = await unknownChange();
    const me = onItsWay({ ...fakeMe, csrf_token: "new-token" });
    const tokens: (string | null)[] = [];
    const real = fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/auth/me")) return Promise.race([me.answer(), noAnswer(init)]);
      if (init?.method === "PATCH") {
        tokens.push(new Headers(init.headers).get("X-CSRF-Token"));
        if (tokens.at(-1) !== "new-token") return refused("csrf_failed", 403);
      }
      return real(input, init);
    });
    await tick(5000); // the first try by itself
    await me.asked;
    return { ...shown, me, tokens };
  }

  test("an old token is renewed, and the next try waits for the new one", async () => {
    const { hook, store, client, me, tokens } = await oldToken();
    await tick(12_000); // longer than the pause before the next try
    me.arrive();
    await wait(client, 11_000);
    expect(tokens).toEqual(["csrf-test-token", "new-token"]);
    expect(hook.result.current.error).toBeNull();
    expect(setsOf(store.document, "a")).toHaveLength(2);
  });

  test("a new token that never comes does not hold the queue", async () => {
    const { client, hook, tokens } = await oldToken();
    let over = false;
    void planSettled(client, PLAN_ID).then(() => (over = true));
    await tick(20_000);
    await until(() => expect(over).toBe(true));
    expect(hook.result.current.error).toMatch(UNKNOWN);
    await tick(10_000);
    await until(() => expect(tokens).toHaveLength(2));
  });

  test("a new token that comes after signing out is not taken", async () => {
    const { client, me, tokens } = await oldToken();
    const real = fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/auth/logout")
        ? new Response(null, { status: 204 })
        : real(input, init),
    );
    await act(async () => signOut());
    const renewed = vi.spyOn(client, "setQueryData");
    me.arrive();
    await turns(50);
    await tick(200_000);
    expect(renewed.mock.calls.filter(([key]) => key === ME_KEY)).toEqual([]);
    expect(client.getQueryData(ME_KEY) ?? null).toBeNull();
    expect(tokens).toHaveLength(1);
  });

  test("a server that goes on refusing, but had saved it: the history says so", async () => {
    const { store, hook, instead, became, client } = await unknownChange("answer lost");
    instead.push(...[1, 2, 3].map(() => refused("internal", 500)));
    await wait(client, 40_000);
    expect(became.saved).toMatchObject({ revision_id: store.revisionId });
    expect(hook.result.current.error).toBeNull();
    expect(store.revision).toBe(2);
  });

  test("quick presses on Check now do not ask the history while the first copy may be on its way", async () => {
    const { store, hook, instead, became, client } = await unknownChange();
    const refusals = () => instead.push(...Array.from({ length: 6 }, () => refused("internal", 500)));
    let id = "";
    const real = fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") id = (JSON.parse(String(init.body)) as { revision_id: string }).revision_id;
      return real(input, init);
    });
    refusals();
    const press = () => act(async () => hook.result.current.checkNow());
    for (let n = 0; n < 5; n++) await press();
    await tick(29_000);
    await act(async () => planSettled(client, PLAN_ID));
    expect(became.saved).toBeUndefined();
    // The first copy arrives after all: it was not called unsaved, so it is not made again.
    store.change([addSet(store.document, "a")], id);
    refusals();
    await wait(client, 61_000);
    expect(became.saved).toMatchObject({ revision_id: store.revisionId });
    expect(hook.result.current.error).toBeNull();
    expect(setsOf(store.document, "a")).toHaveLength(2);
  });

  test("a history that gives no answer is given up after 20 seconds", async () => {
    const { hook, instead, client, became } = await unknownChange();
    instead.push(...Array.from({ length: 5 }, () => refused("internal", 500)));
    const hung = hang((path) => path.endsWith("/revisions"));
    for (let s = 0; s < 60 && hung.asked === 0; s++) {
      await tick(1000);
      await turns(20);
    }
    expect(hung.asked).toBe(1);
    let over = false;
    void planSettled(client, PLAN_ID).then(() => (over = true));
    await tick(19_000);
    await turns(20);
    expect(over).toBe(false);
    await tick(1000);
    await until(() => expect(over).toBe(true));
    expect(became.saved).toBeUndefined();
    expect(hook.result.current.error).toMatch(UNKNOWN);
  });

  test("the plan read again after a conflict is given up after 20 seconds: not saved", async () => {
    const { store, hook, client } = withStore([lift("a"), lift("b")]);
    store.change([updateSet("b-1", { weight_kg: "99.000" })]);
    const hung = hang((path, method) => method === "GET" && path.endsWith(PLAN_ID));
    let saved: unknown = "not known";
    act(() => void hook.result.current.change((doc) => [addSet(doc, "a")])!.then((plan) => (saved = plan)));
    await until(() => expect(hung.asked).toBe(1));
    await tick(20_000);
    await act(async () => planSettled(client, PLAN_ID));
    expect(saved).toBeNull();
    expect(hook.result.current.error).toMatch(/^That change was not saved: no connection/);
    expect(setsOf(store.document, "a")).toHaveLength(1);
  });

  test("opened without signal, a token that never comes does not hold a change, nor Start", async () => {
    const { store, hook, client } = withStore([lift("a")]);
    client.setQueryData(ME_KEY, { ...fakeMe, csrf_token: "" }); // as remembered on the phone
    const hung = hang((path) => path.endsWith("/auth/me"));
    act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
    let started = false;
    void planSettled(client, PLAN_ID).then(() => (started = true));
    for (const n of [1, 2]) {
      await until(() => expect(hung.asked).toBe(n));
      await tick(20_000);
    }
    await until(() => expect(started).toBe(true));
    expect(hook.result.current.error).toMatch(UNKNOWN);
    expect(store.sent).toHaveLength(0);
    hung.letGo();
    await wait(client, 5000);
    expect(hook.result.current.error).toBeNull();
    expect(setsOf(store.document, "a")).toHaveLength(2);
  });
});

test("signal that comes back during the second try is not missed", async () => {
  const { store, hook } = withStore([lift("a")]);
  const real = fetch;
  let patches = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "PATCH" || ++patches > 2) return real(input, init);
    if (patches === 2) window.dispatchEvent(new Event("online"));
    throw new TypeError("Failed to fetch");
  });
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(patches).toBe(3);
  expect(setsOf(store.document, "a")).toHaveLength(2);
});

test("a request without any answer is given up after 20 seconds, as a lost answer", async () => {
  const { store, hook, client } = withStore([lift("a")]);
  const limits: { ms: number; end: AbortController }[] = [];
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    limits.push({ ms, end: new AbortController() });
    return limits.at(-1)!.end.signal;
  });
  const real = fetch;
  const hang = (_: unknown, init?: RequestInit) =>
    init?.method === "PATCH" || init?.method === "POST"
      ? new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(new DOMException("", "TimeoutError"))),
        )
      : real(String(_), init);
  vi.stubGlobal("fetch", hang);
  try {
    act(() => void hook.result.current.change((doc) => [addSet(doc, "a")]));
    for (const n of [1, 2]) {
      await waitFor(() => expect(limits).toHaveLength(n));
      await act(async () => limits[n - 1]!.end.abort());
    }
    await act(async () => planSettled(client, PLAN_ID));
    expect(hook.result.current.error).toMatch(UNKNOWN);
    vi.stubGlobal("fetch", real);
    await backOnline();
    await waitFor(() => expect(hook.result.current.error).toBeNull());

    vi.stubGlobal("fetch", hang);
    const before = limits.length;
    let failed: unknown;
    act(() => {
      hook.result.current.undo(store.revisionId, "only_this").catch((e: unknown) => (failed = e));
    });
    for (const n of [1, 2]) {
      await waitFor(() => expect(limits).toHaveLength(before + n));
      await act(async () => limits.at(-1)!.end.abort());
    }
    await waitFor(() => expect(failed).toMatchObject({ code: ANSWER_LOST }));
    expect(new Set(limits.map(({ ms }) => ms))).toEqual(new Set([20_000]));
  } finally {
    timeout.mockRestore();
  }
});

test("a refused change does not bring back a plan older than the one read meanwhile", async () => {
  const { store, hook, instead, client, cached } = withStore([lift("a"), lift("b")]);
  let refuse!: (answer: Response) => void;
  const real = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "PATCH" ? new Promise<Response>((r) => (refuse = r)) : real(input, init),
  );
  let done: Promise<unknown> | null;
  act(() => {
    done = hook.result.current.change((doc) => [addSet(doc, "a")]);
  });
  store.change([updateSet("b-1", { weight_kg: "99.000" })]);
  await readPlan(client);
  await waitFor(() => expect(refuse).toBeDefined());
  await act(async () => {
    refuse(refused("internal", 500));
    await done;
  });
  expect(setsOf(cached(), "a")).toHaveLength(1);
  expect(setsOf(cached(), "b")[0]).toMatchObject({ weight_kg: "99.000" });
  expect(client.getQueryData(planQuery(PLAN_ID).queryKey)).toMatchObject({ revision_id: store.revisionId });

  // The next change is made on it at once, and one refused after that goes back to it too.
  vi.stubGlobal("fetch", real);
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(store.sent).toHaveLength(1);
  instead.push(refused("internal", 500));
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(setsOf(cached(), "a")).toHaveLength(2);
});

test("a change not saved because the plan was deleted does not bring the plan back", async () => {
  const { hook, client, instead } = await unknownChange();
  client.removeQueries({ queryKey: planQuery(PLAN_ID).queryKey });
  instead.push(refused("plan_archived", 409));
  await backOnline();
  await waitFor(() => expect(hook.result.current.error).not.toMatch(UNKNOWN));
  expect(client.getQueryData(planQuery(PLAN_ID).queryKey)).toBeUndefined();
});

test("a gateway's answer in place of the server's is a lost one", async () => {
  const { store, hook, instead } = withStore([lift("a")]);
  instead.push(new Response("<h1>Bad gateway</h1>", { status: 502 }));
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(hook.result.current.error).toBeNull();
  expect(setsOf(store.document, "a")).toHaveLength(2);
});

test("after the plan changed elsewhere, a lost answer is a new one", async () => {
  const { store, hook, signal } = withStore([lift("a"), lift("b")]);
  store.change([updateSet("b-1", { weight_kg: "99.000" })]);
  // Not arrived; refused, on an old plan; not arrived on the new one; saved.
  signal.push("never arrives", "through", "never arrives", "through");
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(hook.result.current.error).toBeNull();
  expect(setsOf(store.document, "a")).toHaveLength(2);
});

test("after a refusal of an old plan, a browser gone offline is certain that it was not saved", async () => {
  const { store, hook, signal } = withStore([lift("a"), lift("b")]);
  store.change([updateSet("b-1", { weight_kg: "99.000" })]);
  signal.push("never arrives", "through");
  const real = fetch;
  let patches = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH" && ++patches > 2) throw new TypeError("Failed to fetch");
    const answer = await real(input, init);
    if (init?.method !== "PATCH" && patches === 2) browserOffline();
    return answer;
  });
  await act(async () => void (await hook.result.current.change((doc) => [addSet(doc, "a")])));
  expect(hook.result.current.error).toMatch(/^That change was not saved: no connection/);
});

test("an undo is not asked for again after signing out", async () => {
  const { hook, client } = withStore([lift("a")]);
  let asked = 0;
  vi.stubGlobal("fetch", async () => {
    asked += 1;
    forgetPlanQueues(client);
    throw new TypeError("Failed to fetch");
  });
  await act(async () => void (await hook.result.current.undo("rev-1", "only_this").catch(() => null)));
  expect(asked).toBe(1);
});

test("an undo refused when it is asked for again gives the server's reason", async () => {
  const { hook } = withStore([lift("a")]);
  let asked = 0;
  vi.stubGlobal("fetch", async () => {
    if (++asked === 1) throw new TypeError("Failed to fetch");
    return refused("nothing_to_undo", 409);
  });
  let failed: unknown;
  await act(async () => {
    failed = await hook.result.current.undo("rev-1", "only_this").catch((e: unknown) => e);
  });
  expect(failed).toMatchObject({ code: "nothing_to_undo" });
});
