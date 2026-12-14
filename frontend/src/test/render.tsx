// Test helpers: render a screen inside the same providers the app uses, with an in-memory router.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

import { setQueryClient } from "../api/client";

/**
 * Renders `ui` at `path`. "/" and "/onboarding" exist as markers to assert navigation. For a
 * route with params, `path` is the pattern ("/plan/$planId") and `url` the address opened.
 */
export function renderScreen(ui: ReactNode, path = "/screen", url = path) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  const root = createRootRoute({ component: Outlet });
  const routes = [
    createRoute({ getParentRoute: () => root, path, component: () => ui }),
    createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home marker</p> }),
    createRoute({
      getParentRoute: () => root,
      path: "/onboarding",
      component: () => <p>Onboarding marker</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...result, router, queryClient };
}

/** A fetch stub answering by "METHOD path". Unknown requests fail the test loudly. */
export function stubFetch(answers: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const answer = answers[key];
    if (!answer) {
      throw new Error(`Unexpected request: ${key}`);
    }
    return answer();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const fakeMe = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "sam@example.test",
  is_demo: false,
  needs_terms: false,
  health_consent: false,
  csrf_token: "csrf-test-token",
  settings: {
    units: "kg",
    timezone: "UTC",
    locale: "en",
    increments: { barbell: 2.5, dumbbell: 2, machine: 5, cable: 2.5, kettlebell: 4, other: 2.5 },
    default_seconds_per_rep: 3,
    default_setup_s: 60,
  },
};
