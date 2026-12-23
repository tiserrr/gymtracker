// /plan and /plan/$planId: which of the week, the list and an error is shown.
import { screen } from "@testing-library/react";

import { json, renderScreen, stubFetch } from "../../test/render";
import { PlanHome, PlanScreen } from "./PlanScreen";

const plan = (active: boolean) => ({
  id: "plan-1",
  is_active: active,
  revision_id: "rev-1",
  followed_since: null,
  workouts_done: 0,
  prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
  document: { name: "Invented plan", notes: "", schedule: "weekdays", workouts: [] },
});
const notFound = () => json({ error: { code: "plan_not_found" } }, 404);

const home = (answers: Record<string, () => Response | Promise<Response>>) => {
  stubFetch(answers);
  return renderScreen(<PlanHome />, "/plan");
};
const deepLink = (answers: Record<string, () => Response | Promise<Response>>) => {
  stubFetch(answers);
  return renderScreen(<PlanScreen />, "/plan/$planId", "/plan/plan-1");
};

test("/plan shows the followed plan's week", async () => {
  home({
    "GET /api/v1/plans": () => json([plan(true)]),
    "GET /api/v1/plans/plan-1": () => json(plan(true)),
    "GET /api/v1/plans/plan-1/revisions": () => json([]),
  });
  expect(await screen.findByRole("heading", { level: 1, name: "Invented plan" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Plans" })).not.toBeInTheDocument();
});

test("/plan without a followed plan shows the list", async () => {
  home({ "GET /api/v1/plans": () => json([plan(false)]) });
  expect(await screen.findByRole("heading", { level: 1, name: "Plans" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
});

test("/plan shows loading, not the list, until it knows whether a plan is followed", async () => {
  home({ "GET /api/v1/plans": () => new Promise<Response>(() => {}) });
  expect(await screen.findByRole("status")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Plans" })).not.toBeInTheDocument();
  expect(screen.queryByText("No plan yet")).not.toBeInTheDocument();
});

test("/plan without a connection says so", async () => {
  home({ "GET /api/v1/plans": () => Promise.reject(new TypeError("Failed to fetch")) });
  expect(await screen.findByRole("heading", { name: "Could not reach GymTracker" })).toBeVisible();
});

test("a link to a plan that is not yours says it could not load, with a way to All plans", async () => {
  deepLink({ "GET /api/v1/plans/plan-1": notFound, "GET /api/v1/plans": () => json([]) });
  expect(await screen.findByText(/This plan could not be loaded/)).toBeVisible();
  expect(screen.getByRole("link", { name: "All plans" })).toHaveAttribute("href", "/plans");
});

test("a link to a deleted plan, which the server still answers, says the same", async () => {
  deepLink({
    "GET /api/v1/plans/plan-1": () => json(plan(false)),
    "GET /api/v1/plans": () => json([]),
  });
  expect(await screen.findByText(/This plan could not be loaded/)).toBeVisible();
});
