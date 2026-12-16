import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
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
    ],
  },
};

const benchOnly = prepared(
  [exerciseItem("i-1", "bench_press", [repsSet("p1", 90), repsSet("p2", 90)])],
  [preparedItem("i-1", "bench_press", "Bench press")],
);

function renderToday(today: unknown) {
  const fetchMock = stubFetch({
    "GET /api/v1/today": () => json(today),
    "POST /api/v1/workouts/prepare": () => json(benchOnly),
    [`GET /api/v1/plans/${PLAN_ID}`]: () => json(planOut),
  });
  const result = renderScreen(<TodayScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return { ...result, fetchMock };
}

test("without a plan, offers to create one or try the reference plan", async () => {
  renderToday({ plan_id: null, workouts: [], active_session_id: null });

  expect(await screen.findByRole("heading", { name: "No plan yet" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create your first plan" })).toHaveAttribute(
    "href",
    "/plan",
  );
  expect(screen.getByRole("button", { name: "Try the reference plan" })).toBeVisible();
});

test("without a plan, a workout still going on can be resumed", async () => {
  renderToday({
    plan_id: null,
    workouts: [],
    active_session_id: "00000000-0000-4000-8000-0000000000c1",
  });

  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create your first plan" })).toBeVisible();
});

test("shows today's workout with its predicted time and what is in it", async () => {
  renderToday({
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
    active_session_id: null,
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Day A" })).toBeVisible();
  expect(screen.getByText("About 62 min")).toBeVisible();
  expect(await screen.findByText("Bench press")).toBeVisible();
  expect(screen.getByText("2 × 8–10")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
});

test("offers Resume for a workout still going on, and any other workout", async () => {
  const user = userEvent.setup();
  renderToday({
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
    active_session_id: "00000000-0000-4000-8000-0000000000c1",
  });

  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Start another workout" }));
  expect(await screen.findByRole("button", { name: "Start Day B" })).toBeVisible();
});

test("on a rest day, says so and still lets you start a workout", async () => {
  renderToday({ plan_id: PLAN_ID, workouts: [], active_session_id: null });

  expect(await screen.findByRole("heading", { name: "Rest day" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start another workout" })).toBeVisible();
});

test("prepares every workout of the plan ahead, for starting without signal", async () => {
  renderToday({
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "w-a", name: "Day A", predicted_s: 3720, reason: "weekday" }],
    active_session_id: null,
  });

  await vi.waitFor(async () => {
    expect(await cachedPrepared(PLAN_ID, "w-a")).toEqual(benchOnly);
    expect(await cachedPrepared(PLAN_ID, "w-b")).toEqual(benchOnly);
  });
});
