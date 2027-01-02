import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fakeMe, json, onItsWay, renderScreen, stubFetch } from "../../test/render";
import { exerciseItem, exerciseSummary, repsSet } from "../../test/workoutFixtures";
import type { PlanDocument } from "./ops";
import { PlanList } from "./PlanList";

const WEEKS_AGO_11 = new Date(Date.now() - 77 * 86_400_000).toISOString();

function workout(id: string, name: string, weekday: number | null, slugs: string[], notes = "") {
  const items = slugs.map((slug) => exerciseItem(`${id}-${slug}`, slug, [repsSet(`${id}-${slug}-1`, 90)]));
  return { id, name, notes, weekday, sections: [{ id: `${id}-s`, name: null, items }] };
}

const NAMES: Record<string, string> = {
  barbell_squat: "Barbell squat",
  bench_press: "Bench press",
  bent_row: "Bent-over row",
};

function plan(n: number, name: string, extra: Record<string, unknown> = {}, document: Partial<PlanDocument> = {}) {
  return {
    id: `plan-${n}`,
    is_active: false,
    revision_id: `rev-${n}`,
    prediction: { sets_by_muscle: {}, week_total_s: 3600, workouts: {} },
    followed_since: null as string | null,
    workouts_done: 0,
    document: {
      name,
      notes: "",
      schedule: "weekdays",
      workouts: [workout(`w${n}a`, "Day A", 0, ["barbell_squat", "bench_press", "bent_row"])],
      ...document,
    } as PlanDocument,
    ...extra,
  };
}

const followed = (extra: Record<string, unknown> = {}, document: Partial<PlanDocument> = {}) =>
  plan(1, "Three-day strength", { is_active: true, followed_since: WEEKS_AGO_11, workouts_done: 32, ...extra }, document);
const other = () =>
  plan(2, "Two-day full body", {}, {
    workouts: [
      workout("w2a", "Day A", 0, ["barbell_squat"]),
      workout("w2b", "Day B", 3, ["bench_press"]),
    ],
  });

const exercises = () => json(Object.entries(NAMES).map(([slug, name]) => exerciseSummary(slug, name)));

function show(plans: () => unknown[], more: Record<string, () => Response | Promise<Response>> = {}) {
  const fetchMock = stubFetch({
    "GET /api/v1/plans": () => json(plans()),
    "GET /api/v1/me": () => json(fakeMe),
    "GET /api/v1/exercises": exercises,
    ...more,
  });
  return { ...renderScreen(<PlanList />, "/plans"), fetchMock };
}

/** The computer layout: every media query matches. */
function wide() {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

test("the followed plan says its week and workouts, and shows its days", async () => {
  show(() => [followed({}, { workouts: [workout("wa", "Day A", 0, ["barbell_squat"], "Squat, bench and rows.")] }), other()]);

  expect(await screen.findByRole("heading", { level: 2, name: "Three-day strength" })).toBeVisible();
  expect(screen.getByText("You follow this plan. Week 12, 32 workouts done")).toBeVisible();
  const day = screen.getByRole("link", { name: /Day A/ });
  expect(day).toHaveTextContent("Monday. Squat, bench and rows");
  expect(day).toHaveAttribute("href", "/plan/plan-1?day=wa");
  expect(screen.getByRole("link", { name: "Open this week" })).toHaveAttribute("href", "/plan");
  expect(screen.getByRole("heading", { level: 2, name: "Other plans" })).toBeVisible();
  const row = screen.getByRole("link", { name: /Two-day full body/ });
  expect(row).toHaveTextContent("2 workouts a week");
  expect(row).toHaveAttribute("href", "/plan/plan-2");
});

test.each([
  [{ workouts_done: 1 }, "You follow this plan. Week 12, 1 workout done"],
  [{ workouts_done: 0 }, "You follow this plan. Week 12"],
  [{ followed_since: null }, "You follow this plan. 32 workouts done"],
  [{ followed_since: null, workouts_done: 0 }, "You follow this plan."],
])("what the followed plan says with %o", async (extra, line) => {
  show(() => [followed(extra)]);
  expect(await screen.findByText(line)).toBeVisible();
});

test("a day without notes is named by its first three exercises", async () => {
  show(() => [followed()]);
  await waitFor(() =>
    expect(screen.getByRole("link", { name: /Day A/ })).toHaveTextContent(
      "Monday. Barbell squat, Bench press and Bent-over row",
    ),
  );
});

test("the exercises of all plans are asked for in one request", async () => {
  wide();
  const { fetchMock } = show(() => [followed(), other()]);
  await waitFor(() => expect(screen.getAllByText("Bench press").length).toBeGreaterThan(0));

  const asked = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes("/exercises"));
  expect(asked).toHaveLength(1);
});

test("a rotation has no weekday, only the line", async () => {
  show(() => [followed({}, { schedule: "rotation", workouts: [workout("wa", "Day A", null, ["barbell_squat"], "legs first")] })]);
  expect(await screen.findByText("Legs first")).toBeVisible();
  expect(screen.queryByText(/Monday/)).not.toBeInTheDocument();
});

test("on a computer the days list their exercises; a deleted one keeps a readable name", async () => {
  wide();
  show(() => [followed({}, { workouts: [workout("wa", "Day A", 0, ["barbell_squat", "old_move"])] })]);

  const list = await screen.findByRole("list", { name: "Day A" });
  await waitFor(() => expect(within(list).getByText("Barbell squat")).toBeVisible());
  expect(within(list).getByText("Old move")).toBeVisible();
  expect(within(list).getByText("OM")).toBeInTheDocument(); // the disc's initials
});

test("with plans but none followed there is no followed part", async () => {
  show(() => [other()]);
  expect(await screen.findByRole("heading", { level: 2, name: "Your plans" })).toBeVisible();
  expect(screen.queryByText(/You follow this plan/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open this week" })).not.toBeInTheDocument();
});

test("with no plan at all, Create is the main button", async () => {
  show(() => []);
  expect(await screen.findByRole("heading", { name: "No plan yet" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Create a plan" })).toHaveClass("button--primary");
});

test("following another plan moves it up, takes the focus, and happens once", async () => {
  const user = userEvent.setup();
  let active = 1;
  const plans = () => [
    { ...followed(), is_active: active === 1 },
    { ...other(), is_active: active === 2, followed_since: active === 2 ? new Date().toISOString() : null },
  ];
  let answer!: () => void;
  const { fetchMock } = show(plans, {
    "POST /api/v1/plans/plan-2/activate": () =>
      new Promise<Response>((resolve) => {
        answer = () => {
          active = 2;
          resolve(json(plans()[1]));
        };
      }),
  });
  const follow = async () => {
    await user.click(screen.getByRole("button", { name: "More for Two-day full body" }));
    await user.click(screen.getByRole("menuitem", { name: "Follow this plan" }));
  };

  await screen.findByRole("button", { name: "More for Two-day full body" });
  await follow();
  await follow();
  answer();

  const heading = await screen.findByRole("heading", { level: 2, name: "Two-day full body" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByText("You follow this plan. Week 1")).toBeVisible();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/activate"))).toHaveLength(1);
});

test("a plan that could not be followed says so beside it", async () => {
  const user = userEvent.setup();
  show(() => [followed(), other()], {
    "POST /api/v1/plans/plan-2/activate": () => json({ error: { code: "internal" } }, 500),
  });
  const menu = await screen.findByRole("button", { name: "More for Two-day full body" });
  await user.click(menu);
  await user.click(screen.getByRole("menuitem", { name: "Follow this plan" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Could not follow this plan.");
  expect(alert.closest("li")).toHaveTextContent("Two-day full body");
  expect(menu).toHaveFocus();
});

test("a plan is deleted after confirming; logged workouts are said to stay", async () => {
  const user = userEvent.setup();
  let deleted = false;
  show(() => (deleted ? [] : [followed()]), {
    "DELETE /api/v1/plans/plan-1": () => {
      deleted = true;
      return new Response(null, { status: 204 });
    },
  });

  await user.click(await screen.findByRole("button", { name: "More for Three-day strength" }));
  expect(screen.queryByRole("menuitem", { name: "Follow this plan" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(screen.getByRole("alertdialog", { name: "Delete Three-day strength?" })).toHaveTextContent(
    "Workouts you logged with it stay in your progress.",
  );
  expect(deleted).toBe(false);
  await user.click(screen.getByRole("button", { name: "Delete plan" }));

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Deleted Three-day strength"));
  expect(screen.getByRole("heading", { name: "No plan yet" })).toBeVisible();
});

test("New plan makes an empty plan and opens it", async () => {
  const user = userEvent.setup();
  const made = plan(3, "My plan", {}, { workouts: [] });
  const { router, fetchMock } = show(() => [followed()], {
    "POST /api/v1/plans": () => json(made, 201),
  });
  await user.click(await screen.findByRole("button", { name: "New plan" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/plan/plan-3"));
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test("without a connection it says so, never that there are no plans", async () => {
  show(() => [], {
    "GET /api/v1/plans": () => Promise.reject(new TypeError("Failed to fetch")),
  });
  expect(await screen.findByRole("heading", { name: "Could not reach GymTracker" })).toBeVisible();
  expect(screen.queryByText("No plan yet")).not.toBeInTheDocument();
});

test("while the plans load, the title stands alone", async () => {
  show(() => [], { "GET /api/v1/plans": () => new Promise<Response>(() => {}) });
  expect(await screen.findByRole("heading", { level: 1, name: "Plans" })).toBeVisible();
  expect(screen.getByRole("status")).toBeInTheDocument();
  expect(screen.queryByText("No plan yet")).not.toBeInTheDocument();
});

test("two presses on the plus make one plan", async () => {
  const user = userEvent.setup();
  const made = plan(3, "My plan", {}, { workouts: [] });
  const slow = onItsWay(made);
  const { router, fetchMock } = show(() => [followed()], { "POST /api/v1/plans": slow.answer });
  const plus = await screen.findByRole("button", { name: "New plan" });
  await user.click(plus);
  await user.click(plus);
  await slow.asked;
  // Time for a second request, had there been one.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  await act(async () => slow.arrive());
  await waitFor(() => expect(router.state.location.pathname).toBe("/plan/plan-3"));
});

test("while a plan is being followed its row says so, and no other can be", async () => {
  const user = userEvent.setup();
  const third = () => plan(3, "Hotel gym");
  show(() => [followed(), other(), third()], {
    "POST /api/v1/plans/plan-2/activate": () => new Promise<Response>(() => {}),
  });
  await user.click(await screen.findByRole("button", { name: "More for Two-day full body" }));
  await user.click(screen.getByRole("menuitem", { name: "Follow this plan" }));

  const note = await screen.findByText("Following…");
  expect(note.closest("li")).toHaveTextContent("Two-day full body");
  expect(note.closest("li")).toHaveAttribute("aria-busy", "true");
  await user.click(screen.getByRole("button", { name: "More for Hotel gym" }));
  expect(screen.getByRole("menuitem", { name: "Follow this plan" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("a day's name is a heading that sits in valid markup", async () => {
  const { container } = show(() => [followed()]);
  await screen.findByRole("heading", { level: 3, name: "Day A" });
  expect(container.querySelector("span h3")).toBeNull();
});
