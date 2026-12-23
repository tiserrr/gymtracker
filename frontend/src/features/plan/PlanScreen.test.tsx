// /plan and /plan/$planId: which of the week, the list and an error is shown.
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "../../App";
import { setQueryClient } from "../../api/client";
import { plansQuery } from "../../api/queries";
import { createAppRouter } from "../../router";
import { fakeMe, json, onItsWay, renderScreen, stubFetch } from "../../test/render";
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

/** The whole app, with the pages visited before the last one behind it. */
function app(entries: string[], answers: Record<string, () => Response | Promise<Response>>) {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe), ...answers });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  const history = createMemoryHistory({ initialEntries: entries });
  const router = createAppRouter(queryClient, history);
  return { router, queryClient, show: () => render(<App router={router} queryClient={queryClient} />) };
}

const privacy = "/privacy"; // any page without requests of its own to come Back to

test("/plan without a followed plan goes to the list, and Back does not return to it", async () => {
  const { router, show } = app([privacy, "/plan"], {
    "GET /api/v1/plans": () => json([plan(false)]),
  });
  show();
  expect(await screen.findByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/plans");
  await act(async () => router.history.back());
  await waitFor(() => expect(router.state.location.pathname).toBe(privacy));
});

test("the Plan tab pressed on the list does not leave the list in the history twice", async () => {
  const user = userEvent.setup();
  const { router, show } = app([privacy, "/plans"], {
    "GET /api/v1/plans": () => json([plan(false)]),
  });
  show();
  expect(await screen.findByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
  await user.click(screen.getAllByRole("link", { name: "Plan" })[0]!);
  await waitFor(() => expect(router.state.status).toBe("idle"));
  expect(await screen.findByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
  await act(async () => router.history.back());
  await waitFor(() => expect(router.state.location.pathname).toBe(privacy));
});

test("a week unfollowed on another device stays on the screen", async () => {
  let followed = true;
  const list = onItsWay([plan(false)]);
  const { queryClient } = deepLink({
    "GET /api/v1/plans/plan-1": () => json(plan(followed)),
    "GET /api/v1/plans": list.answer,
    "GET /api/v1/auth/me": () => json(fakeMe),
    "GET /api/v1/today": () => json({}, 500),
  });
  const title = { level: 1, name: "Invented plan" } as const;
  expect(await screen.findByRole("heading", title)).toBeVisible();
  followed = false;
  await act(async () => queryClient.invalidateQueries({ queryKey: ["plans", "plan-1"] }));
  await list.asked;
  expect(screen.getByRole("heading", title)).toBeVisible();
  await act(async () => list.arrive());
  expect(screen.getByRole("heading", title)).toBeVisible();
});

test("after following from the list, Open this week shows the week", async () => {
  const user = userEvent.setup();
  let followed = false;
  const { router, show } = app(["/plan"], {
    "GET /api/v1/plans": () => json([plan(followed)]),
    "GET /api/v1/plans/plan-1": () => json(plan(followed)),
    "GET /api/v1/plans/plan-1/revisions": () => json([]),
    "POST /api/v1/plans/plan-1/activate": () => {
      followed = true;
      return json(plan(true));
    },
  });
  show();
  await user.click(await screen.findByRole("button", { name: "More for Invented plan" }));
  await user.click(screen.getByRole("menuitem", { name: "Follow this plan" }));
  await user.click(await screen.findByRole("link", { name: "Open this week" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/plan"));
  expect(await screen.findByRole("heading", { level: 1, name: "Invented plan" })).toBeVisible();
});

test("a list kept from before is asked again before /plan gives up on a followed plan", async () => {
  const { router, queryClient, show } = app(["/plan"], {
    "GET /api/v1/plans": () => json([plan(true)]),
    "GET /api/v1/plans/plan-1": () => json(plan(true)),
    "GET /api/v1/plans/plan-1/revisions": () => json([]),
  });
  queryClient.setQueryData(plansQuery.queryKey, []);
  show();
  expect(await screen.findByRole("heading", { level: 1, name: "Invented plan" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/plan");
});

test("a week that was not kept, without signal, says there is no connection", async () => {
  deepLink({ "GET /api/v1/plans/plan-1": () => Promise.reject(new TypeError("Failed to fetch")) });
  expect(await screen.findByRole("heading", { name: "Could not reach GymTracker" })).toBeVisible();
});

test("a week that waits for the network says there is no connection", async () => {
  onlineManager.setOnline(false);
  try {
    deepLink({});
    expect(await screen.findByRole("heading", { name: "Could not reach GymTracker" })).toBeVisible();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("a deleted plan's week is not shown while the list is still to answer", async () => {
  const list = onItsWay([]);
  deepLink({
    "GET /api/v1/plans/plan-1": () => json(plan(false)),
    "GET /api/v1/plans": list.answer,
  });
  await list.asked;
  expect(screen.queryByRole("heading", { level: 1, name: "Invented plan" })).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toBeInTheDocument();
  await act(async () => list.arrive());
  expect(await screen.findByText(/This plan could not be loaded/)).toBeVisible();
});

test("plan settings opens with the focus on its heading, so no keyboard comes up", async () => {
  const user = userEvent.setup();
  deepLink({
    "GET /api/v1/plans/plan-1": () => json(plan(true)),
    "GET /api/v1/plans/plan-1/revisions": () => json([]),
  });
  await user.click(await screen.findByRole("button", { name: "Plan settings" }));
  const dialog = screen.getByRole("dialog", { name: "Plan settings" });
  const heading = within(dialog).getByRole("heading", { name: "Plan settings" });
  expect(heading).toHaveFocus();
  await user.tab();
  expect(within(dialog).getByRole("textbox", { name: "Plan name" })).toHaveFocus();
  heading.focus();
  await user.tab({ shift: true });
  expect(within(dialog).getByRole("button", { name: "Done" })).toHaveFocus();
});
