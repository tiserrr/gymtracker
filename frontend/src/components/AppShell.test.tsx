// The frame around every signed-in screen: the two menus, the skip link, the demo line and the
// Settings shortcut on phone Today (spec §2.3, §8).
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "../App";
import { setQueryClient } from "../api/client";
import { LOADING_DELAY_MS, Page } from "../features/placeholders/Page";
import { createAppRouter } from "../router";
import { fakeMe, json, stubFetch } from "../test/render";
import { Icon } from "./Icon";

function renderAppAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setQueryClient(queryClient);
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} queryClient={queryClient} />);
  return router;
}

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

/** A signed-in user until they sign out; then the sign-in page can load. */
function signedIn(extra: Partial<typeof fakeMe> = {}) {
  let out = false;
  return stubFetch({
    "GET /api/v1/auth/me": () =>
      out
        ? json({ error: { code: "unauthenticated", detail: null } }, 401)
        : json({ ...fakeMe, ...extra }),
    "GET /api/v1/auth/providers": () => json({ google: false, demo: true }),
    "GET /api/v1/today": noPlan,
    "POST /api/v1/auth/logout": () => {
      out = true;
      return new Response(null, { status: 204 });
    },
  });
}

/** Both menus: the desktop sidebar first, then the phone tab bar. */
async function menus() {
  await screen.findByRole("button", { name: "Use the sample plan" });
  const [sidebar, tabBar] = screen.getAllByRole("navigation", { name: "Main" });
  return { sidebar: sidebar!, tabBar: tabBar! };
}

function linkNames(nav: HTMLElement) {
  return within(nav)
    .getAllByRole("link")
    .map((link) => link.textContent);
}

function filledIcon(name: "today" | "plan") {
  return render(<Icon name={name} filled />).container.innerHTML;
}

test("both menus list Today, Plan, Progress and Exercises in that order", async () => {
  signedIn();
  renderAppAt("/");
  const { sidebar, tabBar } = await menus();

  expect(linkNames(tabBar)).toEqual(["Today", "Plan", "Progress", "Exercises"]);
  expect(linkNames(sidebar).slice(0, 4)).toEqual(["Today", "Plan", "Progress", "Exercises"]);
});

test("the current place is marked and its icon is filled", async () => {
  signedIn();
  renderAppAt("/");
  const { sidebar, tabBar } = await menus();
  const filled = filledIcon("today");

  for (const nav of [sidebar, tabBar]) {
    const today = within(nav).getByRole("link", { name: "Today" });
    expect(today).toHaveAttribute("aria-current", "page");
    expect(today.querySelector("svg")!.outerHTML).toBe(filled);
    const plan = within(nav).getByRole("link", { name: "Plan" });
    expect(plan).not.toHaveAttribute("aria-current");
    expect(plan.querySelector("svg")).not.toBeNull();
    expect(plan.querySelector("svg")!.outerHTML).not.toBe(filledIcon("plan"));
  }
});

test.each(["/plan", "/plans", "/plan/p1", "/plan/p1/history"])(
  "Plan is the marked place on %s",
  async (path) => {
    signedIn();
    renderAppAt(path);
    const navs = await screen.findAllByRole("navigation", { name: "Main" });
    for (const nav of navs) {
      expect(within(nav).getByRole("link", { name: "Plan" })).toHaveAttribute("aria-current", "page");
      expect(within(nav).getByRole("link", { name: "Today" })).not.toHaveAttribute("aria-current");
    }
  },
);

test("Rehab, and Agents while they are switched off, are in neither menu", async () => {
  signedIn();
  renderAppAt("/");
  const { sidebar, tabBar } = await menus();

  for (const nav of [sidebar, tabBar]) {
    expect(within(nav).queryByRole("link", { name: "Rehab" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Agents" })).toBeNull();
  }
});

test.each(["/rehab"])("%s still shows the not-ready page", async (path) => {
  signedIn();
  renderAppAt(path);

  expect(await screen.findByText("Coming in a later update")).toBeVisible();
});

test("Settings is in the sidebar, below the main places", async () => {
  signedIn();
  renderAppAt("/");
  const { sidebar, tabBar } = await menus();

  expect(linkNames(sidebar)).toEqual(["Today", "Plan", "Progress", "Exercises", "Settings"]);
  expect(within(sidebar).getByRole("link", { name: "Settings" })).toHaveAttribute(
    "href",
    "/settings",
  );
  expect(within(tabBar).queryByRole("link", { name: "Settings" })).toBeNull();
});

test("phone Today has a Settings icon button", async () => {
  signedIn();
  renderAppAt("/");
  await menus();

  const settings = within(screen.getByRole("main")).getByRole("link", { name: "Settings" });
  expect(settings).toHaveAttribute("href", "/settings");
  expect(settings).toHaveClass("icon-button");
  expect(settings.querySelector("svg")).not.toBeNull();
});

test("a demo shows one line with Leave the demo, which signs out", async () => {
  const user = userEvent.setup();
  const fetchMock = signedIn({ is_demo: true });
  const router = renderAppAt("/");
  await menus();

  expect(screen.getByText(/This is a demo/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Leave the demo" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining("/api/v1/auth/logout"),
    expect.objectContaining({ method: "POST" }),
  );
});

test("a skip link to the content is the first focus stop", async () => {
  const user = userEvent.setup();
  signedIn();
  renderAppAt("/");
  await menus();

  await user.tab();
  const skip = screen.getByRole("link", { name: "Skip to content" });
  expect(skip).toHaveFocus();
  expect(skip).toHaveAttribute("href", "#main");
  expect(screen.getByRole("main")).toHaveAttribute("id", "main");
});

test("a loading page shows its title at once and says Loading only after 400 ms", () => {
  vi.useFakeTimers();
  try {
    render(
      <Page title="Plans" loading>
        <p>Content</p>
      </Page>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Plans" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.queryByText("Content")).toBeNull();
    act(() => vi.advanceTimersByTime(LOADING_DELAY_MS));
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
  } finally {
    vi.useRealTimers();
  }
});

test("a page puts its way back, tools and subtitle around the title", () => {
  render(
    <Page title="Plan history" subtitle="Three-day strength" back={<a href="/plan">Back</a>} tools={<button type="button">Create</button>}>
      <p>Content</p>
    </Page>,
  );

  expect(screen.getByRole("heading", { level: 1, name: "Plan history" })).toBeVisible();
  expect(screen.getByText("Three-day strength")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Create" })).toBeVisible();
  expect(screen.getByText("Content")).toBeVisible();
});
