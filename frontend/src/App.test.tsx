import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";

import { App } from "./App";
import { setQueryClient } from "./api/client";
import { createAppRouter } from "./router";
import { fakeMe, json, stubFetch } from "./test/render";

function renderAppAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} queryClient={queryClient} />);
  return router;
}

const unauthenticated = () => json({ error: { code: "unauthenticated", detail: null } }, 401);

test("a signed-out visitor is sent to sign-in", async () => {
  stubFetch({
    "GET /api/v1/auth/me": unauthenticated,
    "GET /api/v1/auth/providers": () => json({ google: false, demo: true }),
  });
  const router = renderAppAt("/progress");

  expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/sign-in");
});

test("a new user must finish onboarding first", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json({ ...fakeMe, needs_terms: true }) });
  const router = renderAppAt("/");

  expect(await screen.findByRole("heading", { name: "Before you start" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/onboarding");
});

const noPlan = () =>
  json({
    plan_id: null,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
  });

test("a signed-in user sees Today with the navigation", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe), "GET /api/v1/today": noPlan });
  renderAppAt("/");

  expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Plan" }).length).toBeGreaterThan(0);
});

test("a demo visitor sees the demo banner", async () => {
  stubFetch({
    "GET /api/v1/auth/me": () => json({ ...fakeMe, is_demo: true }),
    "GET /api/v1/today": noPlan,
  });
  renderAppAt("/");

  expect(await screen.findByText(/This is a demo/)).toBeVisible();
});

test("Rehab is announced for a later update", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  renderAppAt("/rehab");

  expect(await screen.findByText("Coming in a later update")).toBeVisible();
});
