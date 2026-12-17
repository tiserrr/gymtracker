import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { Today } from "../../api/queries";
import { cachedPrepared } from "../../offline/db";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { exerciseItem, prepared, preparedItem, repsSet } from "../../test/workoutFixtures";
import { TodayScreen } from "./TodayScreen";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

const planOut = {
  id: PLAN_ID,
  is_active: true,
  revision_id: "00000000-0000-4000-8000-0000000000aa",
  prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
  document: {
    name: "Invented plan",
    notes: "",
    schedule: "weekdays",
    workouts: [
      {
        id: "w-a",
        name: "Day A",
        notes: "",
        weekday: 0,
        sections: [
          {
            id: "s-1",
            name: null,
            items: [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)])],
          },
        ],
      },
      { id: "w-b", name: "Day B", notes: "", weekday: 2, sections: [] },
      { id: "w-c", name: "Day C", notes: "", weekday: 4, sections: [] },
    ],
  },
};

const benchOnly = prepared(
  [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)])],
  [preparedItem("i-1", "bench_press", "Bench press")],
);

type WeekWorkout = Today["week"][number];
const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";

// Wednesday 16 December 2026: Day A on Monday, Day B on Wednesday, Day C on Friday.
const dayA = (state: WeekWorkout["state"], done_on: string | null = null): WeekWorkout => ({
  workout_id: "w-a",
  name: "Day A",
  weekday: 0,
  predicted_s: 3720,
  state,
  done_on,
});
const dayB = (state: WeekWorkout["state"], done_on: string | null = null): WeekWorkout => ({
  workout_id: "w-b",
  name: "Day B",
  weekday: 2,
  predicted_s: 3480,
  state,
  done_on,
});
const dayC: WeekWorkout = {
  workout_id: "w-c",
  name: "Day C",
  weekday: 4,
  predicted_s: 2640,
  state: "upcoming",
  done_on: null,
};
const toFriday = { workout_id: "w-c", date: "2026-12-18" };

function answer(parts: Partial<Today>): Today {
  return {
    plan_id: PLAN_ID,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    active_session_id: null,
    ...parts,
  };
}

function renderToday(today: Today) {
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(today),
    "POST /api/v1/workouts/prepare": () => json(benchOnly),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(planOut),
    [`GET /api/v1/sessions/${SESSION_ID}`]: () =>
      json({ id: SESSION_ID, plan_id: PLAN_ID, workout_id: "w-b", workout_name: "Day B" }),
  });
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return { ...result, fetchMock };
}

test("without a plan, offers to create one or try the reference plan", async () => {
  renderToday(answer({ plan_id: null }));

  expect(await screen.findByRole("heading", { name: "No plan yet" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create your first plan" })).toHaveAttribute(
    "href",
    "/plan",
  );
  expect(screen.getByRole("button", { name: "Try the reference plan" })).toBeVisible();
});

test("without a plan, a workout still going on can be resumed", async () => {
  renderToday(answer({ plan_id: null, active_session_id: SESSION_ID }));

  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create your first plan" })).toBeVisible();
});

test("shows today's workout with its predicted time, the week and what is in it", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day A" })).toBeVisible();
  expect(screen.getByText("About 62 min")).toBeVisible();
  expect(screen.getByText("Day B is Wednesday.")).toBeVisible();
  expect(await screen.findByText("Bench press")).toBeVisible();
  expect(screen.getByText("2 × 8–10")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toHaveClass("button--primary");
  expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
});

test("a waiting workout is offered by its name, ready when you are", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "waiting" }],
      week: [dayA("open"), dayB("waiting"), dayC],
      next: toFriday,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByText("Ready when you are. About 58 min")).toBeVisible();
  expect(screen.getByText("Day C is Friday.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toHaveClass("button--primary");
});

test("with nothing planned today, the next workout can be started now", async () => {
  const user = userEvent.setup();
  const { router } = renderToday(
    answer({
      week: [dayA("done", "2026-12-14"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 2,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Next is Day C" })).toBeVisible();
  expect(screen.getByText("Friday. About 44 min")).toBeVisible();
  expect(screen.getByText("Day A and Day B done.")).toBeVisible();
  const start = screen.getByRole("button", { name: "Start it now" });
  expect(start).toHaveClass("button--secondary");
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();

  await user.click(start);

  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

test("resuming with nothing offered: the session is the title, and the next is still said", async () => {
  renderToday(
    answer({
      week: [dayA("done", "2026-12-14"), dayB("done", "2026-12-16"), dayC],
      next: toFriday,
      done_this_week: 2,
      active_session_id: SESSION_ID,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByText("About 58 min")).toBeVisible();
  expect(screen.getByText("Day A and Day B done. Day C is Friday.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.queryByText(/Ready when you are/)).not.toBeInTheDocument();
});

test("a workout in progress: its name is the title and the button resumes it", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
      active_session_id: SESSION_ID,
    }),
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Day B" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Resume" })).toHaveClass("button--primary");
  expect(screen.queryByText(/Ready when you are/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start workout" })).not.toBeInTheDocument();
});

test("Other day lists the week, and choosing a workout starts it", async () => {
  const user = userEvent.setup();
  const { router } = renderToday(
    answer({
      workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "weekday" }],
      week: [dayA("done", "2026-12-14"), dayB("today"), dayC],
      next: toFriday,
      done_this_week: 1,
    }),
  );

  await user.click(await screen.findByRole("button", { name: "Other day" }));
  const sheet = screen.getByRole("dialog", { name: "Other day" });
  expect(within(sheet).getByText("Today, 58 minutes")).toBeVisible();
  expect(within(sheet).getByText("Friday, 44 minutes")).toBeVisible();
  expect(within(sheet).getByText("Done on Monday. Do it again, 62 minutes")).toBeVisible();

  await user.click(within(sheet).getByRole("button", { name: /Day A/ }));

  await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/workout\//));
});

test("a plan with no workouts says it is a rest day", async () => {
  renderToday(answer({}));

  expect(await screen.findByRole("heading", { name: "Rest day" })).toBeVisible();
});

test("prepares every workout of the plan ahead, for starting without signal", async () => {
  renderToday(
    answer({
      workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
      week: [dayA("today"), dayB("upcoming"), dayC],
      next: { workout_id: "w-b", date: "2026-12-16" },
    }),
  );

  await vi.waitFor(async () => {
    expect(await cachedPrepared(PLAN_ID, "w-a")).toEqual(benchOnly);
    expect(await cachedPrepared(PLAN_ID, "w-b")).toEqual(benchOnly);
    expect(await cachedPrepared(PLAN_ID, "w-c")).toEqual(benchOnly);
  });
});
