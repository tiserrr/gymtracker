// The first day (spec redesign §3 "New account", pictures new-account-*): Today without a plan.
import { onlineManager } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { Board, PlanOut, Today } from "../../api/queries";
import { rememberUser } from "../../offline/db";
import { userDate } from "../../offline/today";
import { setMeta } from "../../test/meta";
import { expectInOrder, fakeMe, json, onItsWay, renderScreen, stubFetch } from "../../test/render";
import { boardAnswer, PLAN_ID, todayAnswer } from "../../test/todayFixtures";
import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { TodayScreen } from "./TodayScreen";

const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";
const LINE =
  "Finish one workout and it's yours. Start with a ready plan and change it any time.";
const FIRST = "Your first plate is waiting";
const CHOOSE = "Choose a plan to follow";

const noPlan = (parts: Partial<Today> = {}): Today =>
  todayAnswer({
    plan_id: null,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    ...parts,
  });

const milestone = (now: string, next: string, toGo: string): Board["goal"] => ({
  family: "workouts",
  slug: null,
  name: null,
  now,
  next,
  to_go: toGo,
  fraction: Number(now) / Number(next),
});

const nothing = () =>
  boardAnswer({
    goal: milestone("0", "1", "1"),
    nearly: [],
    stacks: [],
    plates: [],
    plates_total: 0,
  });

const history = () => boardAnswer({ goal: milestone("3", "5", "2") });

const bench = prepared(
  [exerciseItem("i-1", "bench_press", [repsSet("p1", 90)])],
  [preparedItem("i-1", "bench_press", "Bench press")],
);

const SECOND_ID = "00000000-0000-4000-8000-0000000000b2";
const sample = { id: PLAN_ID, is_active: false } as PlanOut;

type Answers = Record<string, () => Response | Promise<Response>>;

const noAnswer = (): Response => {
  throw new TypeError("Failed to fetch");
};

/** A server without a plan until the sample one is imported and activated. */
function server({
  board = nothing(),
  plans = [] as PlanOut[],
  today = noPlan(),
} = {}) {
  let active = false;
  const answers: Answers = {
    "GET /api/v1/today": () => json(active ? todayAnswer() : today),
    "GET /api/v1/progress/board": () => json(board),
    "GET /api/v1/plans": () => json(plans),
    "POST /api/v1/plans/import": () => json(sample),
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => {
      active = true;
      return json({ ...sample, is_active: true });
    },
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json({ ...sample, document: { workouts: [] } }),
    "POST /api/v1/workouts/prepare": () => json(bench),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: null, workout_id: "w-b", workout_name: "Day B" }),
  };
  return answers;
}

/** A server that keeps a deleted plan archived, and refuses to activate it (plans/service.py). */
function deletablePlans() {
  const ids = [PLAN_ID, SECOND_ID];
  const archived = new Set<string>();
  let active: string | null = null;
  let made = 0;
  const activate = (id: string) => () => {
    if (archived.has(id)) return json({ error: { code: "plan_archived" } }, 409);
    active = id;
    return json({ ...sample, id, is_active: true });
  };
  const remove = (id: string) => {
    archived.add(id);
    if (active === id) active = null;
  };
  const answers: Answers = {
    ...server(),
    "GET /api/v1/today": () => json(active ? todayAnswer({ plan_id: active }) : noPlan()),
    "POST /api/v1/plans/import": () => json({ ...sample, id: ids[made++] }),
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: activate(PLAN_ID),
    [`POST /api/v1/plans/${SECOND_ID}/activate`]: activate(SECOND_ID),
    [`GET /api/v1/plans/${SECOND_ID}`]: () => json({ ...sample, document: { workouts: [] } }),
  };
  return {
    answers,
    active: () => active,
    remove,
    deleteActive: () => remove(active!),
  };
}

function show(answers = server()) {
  const fetchMock = stubFetch(answers);
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  const asked = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url).length;
  return { ...result, fetchMock, imports: () => asked("/api/v1/plans/import") };
}

afterEach(() => onlineManager.setOnline(true));

const useSample = () => screen.findByRole("button", { name: "Use the sample plan" });
const h1 = () => screen.getByRole("heading", { level: 1 });

test("a new account: the first plate waits, with the sample plan as the main button", async () => {
  const { container } = show();

  expect(await screen.findByRole("heading", { level: 1, name: FIRST })).toBeVisible();
  expect(screen.getByText(LINE)).toBeVisible();
  expect(screen.getByRole("img", { name: "First workout plate, 1 workout to go" })).toBeVisible();
  // An empty ring, and the plate alone: no words under it (picture new-account-phone).
  expect(container.querySelector(".plate__ring")).toBeNull();
  expect(screen.queryByText(/to go$/)).not.toBeInTheDocument();
  expect(await useSample()).toHaveClass("button--primary");
  const own = screen.getByRole("link", { name: "Build my own" });
  expect(own).toHaveAttribute("href", "/plan");
  expect(own).toHaveClass("button--secondary");
  expect(screen.queryByText(CHOOSE)).not.toBeInTheDocument();
  expect(screen.queryByText("No plan yet")).not.toBeInTheDocument();
});

test("until the figures answer, no title is claimed, and the buttons are there", async () => {
  const board = onItsWay(history());
  show({ ...server(), "GET /api/v1/progress/board": board.answer });
  await board.asked;

  expect(await useSample()).toBeVisible();
  expect(screen.getByRole("link", { name: "Build my own" })).toBeVisible();
  expect(screen.queryByText(FIRST)).not.toBeInTheDocument();
  expect(screen.queryByText(CHOOSE)).not.toBeInTheDocument();
  expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  expect(h1()).toHaveTextContent("Today"); // said to screen readers only

  board.arrive();
  expect(await screen.findByRole("heading", { level: 1, name: CHOOSE })).toBeVisible();
});

test("no plan but history: choose a plan, the next workouts plate, and what was earned", async () => {
  const { container } = show(server({ board: history() }));

  expect(await screen.findByRole("heading", { level: 1, name: CHOOSE })).toBeVisible();
  expect(screen.getByRole("img", { name: "5 workouts plate, 2 workouts to go" })).toBeVisible();
  expect(container.querySelector(".plate__ring")).not.toBeNull();
  expect(screen.getByText("2 workouts to go")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "22 plates won" })).toBeVisible();
  expect(screen.queryByText("Nearly yours")).not.toBeInTheDocument();
  expect(screen.queryByText(FIRST)).not.toBeInTheDocument();
});

test("workouts long ago are history too", async () => {
  show(
    server({
      board: boardAnswer({
        goal: milestone("3", "5", "2"),
        nearly: [],
        stacks: [],
        plates: [],
        plates_total: 0,
      }),
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: CHOOSE })).toBeVisible();
  expect(screen.queryByText("Last two weeks")).not.toBeInTheDocument();
  expect(screen.queryByText(/plates? won/)).not.toBeInTheDocument();
});

test("figures that fail: no first plate is claimed, and they can be asked again", async () => {
  const user = userEvent.setup();
  let fail = true;
  show({
    ...server(),
    "GET /api/v1/progress/board": () => (fail ? json({}, 500) : json(nothing())),
  });

  expect(await screen.findByText("Your plates and blocks did not load.")).toBeVisible();
  expect(h1()).toHaveTextContent(CHOOSE);
  expect(screen.queryByText(FIRST)).not.toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /plate/ })).not.toBeInTheDocument();
  expect(await useSample()).toBeVisible();

  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { level: 1, name: FIRST })).toBeVisible();
});

test("without signal: said so, and the buttons may be tried and fail", async () => {
  const user = userEvent.setup();
  await rememberUser(fakeMe);
  await setMeta("today", { date: userDate(), today: noPlan(), finished: {} });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const { queryClient } = renderScreen(<TodayScreen />);
  queryClient.setQueryData(ME_KEY, fakeMe);

  expect(await screen.findByText("Your plates and blocks did not load.")).toBeVisible();
  expect(screen.getByText("Offline, saved here")).toBeVisible();
  expect(h1()).toHaveTextContent(CHOOSE);
  const button = await useSample();
  expect(button).not.toHaveAttribute("aria-disabled");
  await user.click(button);
  expect(await screen.findByText(/The sample plan could not be set up/)).toBeVisible();
});

test("with plans that are not active, the second button leads to them", async () => {
  show(server({ board: history(), plans: [sample] }));

  const link = await screen.findByRole("link", { name: "See my plans" });
  expect(link).toHaveAttribute("href", "/plans");
  expect(screen.queryByRole("link", { name: "Build my own" })).not.toBeInTheDocument();
  expect(await useSample()).toHaveClass("button--primary");
});

test("a workout still going on: Resume is the main button", async () => {
  show(server({ today: noPlan({ active_session_id: SESSION_ID }) }));

  const resume = await screen.findByRole("button", { name: "Resume" });
  expect(resume).toHaveClass("button--primary");
  expect(await useSample()).toHaveClass("button--secondary");
  const own = screen.getByRole("link", { name: "Build my own" });
  expectInOrder(resume, await useSample(), own);
});

test("the sample plan becomes the plan, and Today shows its workout", async () => {
  const user = userEvent.setup();
  const { fetchMock, imports } = show();

  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeVisible();
  expect(imports()).toBe(1);
  // Said to be ours, so that an agent does not take it for a plan they chose.
  const [, sent] = fetchMock.mock.calls.find(([url]) => url === "/api/v1/plans/import")!;
  expect(JSON.parse(sent!.body as string)).toMatchObject({ sample: true });
});

test("tapped twice, or again while it runs: one plan", async () => {
  const user = userEvent.setup();
  const slow = onItsWay(sample);
  const { imports } = show({ ...server(), "POST /api/v1/plans/import": slow.answer });

  const button = await useSample();
  await user.dblClick(button);
  await slow.asked;
  await user.click(button);
  expect(button).toHaveAttribute("aria-busy", "true");

  slow.arrive();
  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(1);
});

test("the plan being made does not rename the second button meanwhile", async () => {
  const user = userEvent.setup();
  const plans: PlanOut[] = [];
  const later = onItsWay(todayAnswer());
  let activated = false;
  const { queryClient } = show({
    ...server({ plans }),
    "GET /api/v1/today": () => (activated ? later.answer() : json(noPlan())),
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => {
      activated = true;
      plans.push(sample);
      return json({ ...sample, is_active: true });
    },
  });

  await user.click(await useSample());
  await later.asked;
  // As the Plan tab, or anything else, may refresh the list while Today is still on its way.
  await act(() => queryClient.invalidateQueries({ queryKey: ["plans"] }));

  expect(screen.getByRole("link", { name: "Build my own" })).toBeVisible();
});

test("a plan list that never answers does not keep the button busy", async () => {
  const user = userEvent.setup();
  let lists = 0;
  show({
    ...server(),
    "GET /api/v1/plans": () => (lists++ ? new Promise<Response>(() => {}) : json([])),
  });

  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
});

test("activation refused and a plan list that never answers: said, not spinning", async () => {
  const user = userEvent.setup();
  let lists = 0;
  show({
    ...server(),
    "GET /api/v1/plans": () => (lists++ ? new Promise<Response>(() => {}) : json([])),
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: noAnswer,
  });

  await user.click(await useSample());

  expect(await screen.findByRole("alert")).toBeVisible();
  expect(await useSample()).not.toHaveAttribute("aria-busy");
});

test("left and opened again while the plan is made: still one plan", async () => {
  const user = userEvent.setup();
  const slow = onItsWay(sample);
  const { imports, router } = show({ ...server(), "POST /api/v1/plans/import": slow.answer });

  await user.click(await useSample());
  await slow.asked;
  await act(() => router.navigate({ to: "/" }));
  expect(await screen.findByText("Home marker")).toBeVisible();
  act(() => router.history.push("/screen"));
  await user.click(await useSample());
  slow.arrive();

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(1);
});

test("on a low phone the failure takes the line under the title, so it covers nothing", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-height"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const user = userEvent.setup();
  const { container } = show({ ...server(), "POST /api/v1/plans/import": () => json({}, 500) });
  expect(await screen.findByText(LINE)).toBeVisible();

  await user.click(await useSample());

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The sample plan could not be set up.");
  expect(container.querySelector(".frame__head")).toContainElement(alert);
  expect(screen.queryByText(LINE)).not.toBeInTheDocument();
});

test("a failure is said beside the buttons, and the button works again", async () => {
  const user = userEvent.setup();
  let fail = true;
  const { imports } = show({
    ...server(),
    "POST /api/v1/plans/import": () => (fail ? json({}, 500) : json(sample)),
  });

  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The sample plan could not be set up. Check your connection and try again.",
  );

  fail = false;
  await user.click(await useSample());
  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(2);
});

test("made but not activated: trying again makes no second plan", async () => {
  const user = userEvent.setup();
  const answers = server();
  const activate = answers[`POST /api/v1/plans/${PLAN_ID}/activate`]!;
  let fail = true;
  const { imports } = show({
    ...answers,
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => (fail ? json({}, 500) : activate()),
  });

  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toBeVisible();
  fail = false;
  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(1);
});

test("set up, deleted, pressed again: a new active plan", async () => {
  const user = userEvent.setup();
  const plans = deletablePlans();
  const { imports, queryClient } = show(plans.answers);

  await user.click(await useSample());
  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  plans.deleteActive();
  await act(() => queryClient.invalidateQueries({ queryKey: ["today"] }));
  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(2);
  expect(plans.active()).toBe(SECOND_ID);
});

test("made, not activated, then deleted elsewhere: the same press makes it anew", async () => {
  const user = userEvent.setup();
  const plans = deletablePlans();
  let fail = true;
  const activate = plans.answers[`POST /api/v1/plans/${PLAN_ID}/activate`]!;
  const { imports } = show({
    ...plans.answers,
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => (fail ? json({}, 500) : activate()),
  });

  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toBeVisible();
  fail = false;
  plans.remove(PLAN_ID);
  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(2);
});

test("activation without an answer, then pressed again: one plan", async () => {
  const user = userEvent.setup();
  const answers = server();
  const activate = answers[`POST /api/v1/plans/${PLAN_ID}/activate`]!;
  let lost = true;
  const { imports } = show({
    ...answers,
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => (lost ? noAnswer() : activate()),
  });

  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toBeVisible();
  // Still no answer: the plan is kept in mind.
  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toBeVisible();
  lost = false;
  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(1);
});

test("another person signs in: the plan made for the one before is not touched", async () => {
  const user = userEvent.setup();
  const answers = server();
  const activate = answers[`POST /api/v1/plans/${PLAN_ID}/activate`]!;
  let lost = true;
  const { imports, queryClient, fetchMock } = show({
    ...answers,
    "POST /api/v1/plans/import": () => json(lost ? sample : { ...sample, id: SECOND_ID }),
    [`POST /api/v1/plans/${PLAN_ID}/activate`]: () => (lost ? noAnswer() : activate()),
    [`POST /api/v1/plans/${SECOND_ID}/activate`]: () => activate(),
  });

  await user.click(await useSample());
  expect(await screen.findByRole("alert")).toBeVisible();
  lost = false;
  act(() => {
    queryClient.setQueryData(ME_KEY, { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" });
  });
  fetchMock.mockClear();
  await user.click(await useSample());

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(imports()).toBe(1); // counted since the change of person
  expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(
    `/api/v1/plans/${PLAN_ID}/activate`,
  );
});

test("figures paused without signal count as failed", async () => {
  onlineManager.setOnline(false);
  const { queryClient } = show({ ...server(), "GET /api/v1/progress/board": noAnswer });
  // As in the app, but without the wait between retries.
  queryClient.setDefaultOptions({ queries: { networkMode: "offlineFirst", retryDelay: 0 } });

  expect(await screen.findByText("Your plates and blocks did not load.")).toBeVisible();
  expect(h1()).toHaveTextContent(CHOOSE);
});

test("a plan and no history is the normal Today", async () => {
  show(server({ today: todayAnswer() }));

  expect(await screen.findByRole("button", { name: "Start workout" })).toBeVisible();
  expect(screen.queryByText(FIRST)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use the sample plan" })).not.toBeInTheDocument();
});

test("on a wide screen the buttons stand with the words, before the plate", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const { container } = show();

  const plate = await screen.findByRole("img", { name: /^First workout plate/ });
  expectInOrder(await useSample(), plate);
  expect(container.querySelector(".today__dock")).toBeNull();
});
