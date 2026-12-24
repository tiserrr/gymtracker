import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { RevisionSummary } from "../../api/queries";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { exerciseItem, exerciseSummary, repsSet } from "../../test/workoutFixtures";
import { HistoryScreen } from "./HistoryScreen";
import type { PlanDocument } from "./ops";

const document: PlanDocument = {
  name: "Invented plan",
  notes: "",
  schedule: "weekdays",
  workouts: [
    {
      id: "w-a",
      name: "Day A",
      notes: "",
      weekday: 0,
      sections: [{ id: "s-a", name: null, items: [exerciseItem("i-squat", "barbell_squat", [repsSet("p1", 90)])] }],
    },
    { id: "w-b", name: "Day B", notes: "", weekday: 2, sections: [] },
  ],
};
const plan = {
  id: "plan-1",
  is_active: true,
  revision_id: "rev-3",
  document,
  prediction: { workouts: {}, week_total_s: 0, sets_by_muscle: {} },
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function revision(n: number, touched: string[], extra: Partial<RevisionSummary> = {}): RevisionSummary {
  return {
    id: `rev-${n}`,
    number: n,
    created_at: ago(10 - n * 2),
    actor_kind: "user",
    actor_label: "You",
    reason: null,
    undoes_revision_id: null,
    touched_ids: touched,
    ...extra,
  };
}

function open(revisions: RevisionSummary[], more: Record<string, () => Response> = {}) {
  stubFetch({
    "GET /api/v1/plans/plan-1": () => json(plan),
    "GET /api/v1/plans/plan-1/revisions": () => json(revisions),
    "GET /api/v1/exercises/barbell_squat": () =>
      json({ ...exerciseSummary("barbell_squat", "Barbell Squat"), instructions: [], cues: [] }),
    ...more,
  });
  const rendered = renderScreen(<HistoryScreen />, "/plan/$planId/history", "/plan/plan-1/history");
  rendered.queryClient.setQueryData(ME_KEY, fakeMe);
  return rendered;
}

test("each change says what it changed: the exercise and its workout, else the plan", async () => {
  open([
    revision(1, []),
    revision(2, ["p1"]),
    revision(3, ["p1", "w-b"]),
  ]);
  expect(await screen.findByText(/You changed Barbell Squat in Day A/)).toBeInTheDocument();
  expect(screen.getByText(/You changed the plan/)).toBeInTheDocument();
  expect(screen.getByText(/You created the plan/)).toBeInTheDocument();
});

test("undo goes through the plan's change queue and reports nothing left to undo", async () => {
  const user = userEvent.setup();
  open([revision(1, []), revision(2, ["p1"])], {
    "GET /api/v1/plans/plan-1/revisions/rev-2/conflicts": () => json([]),
    "POST /api/v1/plans/plan-1/revisions/rev-2/undo": () =>
      json({ error: { code: "nothing_to_undo", detail: null } }, 409),
  });
  await user.click(await screen.findByRole("button", { name: /Undo: You changed Barbell Squat/ }));
  expect(await screen.findByText(/Nothing to undo/)).toBeInTheDocument();
});

test("names the plan, leads back to it, and the first change has no Undo", async () => {
  // A day to the minute is yesterday at any time of day; more is two days ago just after midnight.
  open([revision(1, []), revision(2, ["p1"], { reason: "Two weeks at the top of the range", created_at: ago(24 * 60) })]);
  expect(await screen.findByText("Invented plan")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to plan" })).toHaveAttribute("href", "/plan/plan-1");
  expect((await screen.findByText(/^Two weeks at the top of the range\./)).textContent).toBe(
    "Two weeks at the top of the range. Yesterday",
  );
  expect(screen.getAllByRole("button", { name: /^Undo/ })).toHaveLength(1);
});

test("a finished undo is announced where it can be seen", async () => {
  const user = userEvent.setup();
  open([revision(1, []), revision(2, ["p1"])], {
    "GET /api/v1/plans/plan-1/revisions/rev-2/conflicts": () => json([]),
    "POST /api/v1/plans/plan-1/revisions/rev-2/undo": () => json(plan),
  });
  await user.click(await screen.findByRole("button", { name: /Undo: You changed Barbell Squat/ }));
  const note = await screen.findByText(/^Undone\./);
  expect(note).toBeVisible();
  expect(note.closest("[role=status]")).not.toBeNull();
});

test("an undo without an answer is asked for twice, and then not called undone or failed", async () => {
  const user = userEvent.setup();
  let asked = 0;
  open([revision(1, []), revision(2, ["p1"])], {
    "GET /api/v1/plans/plan-1/revisions/rev-2/conflicts": () => json([]),
    "POST /api/v1/plans/plan-1/revisions/rev-2/undo": () => {
      asked += 1;
      throw new TypeError("Failed to fetch");
    },
  });
  await user.click(await screen.findByRole("button", { name: /Undo: You changed Barbell Squat/ }));
  expect(await screen.findByText(/it is not known yet whether that was undone/)).toBeVisible();
  expect(asked).toBe(2);
});

test("the history of a plan that is not yours offers All plans", async () => {
  const notFound = () => json({ error: { code: "plan_not_found" } }, 404);
  open([], {
    "GET /api/v1/plans/plan-1": notFound,
    "GET /api/v1/plans/plan-1/revisions": notFound,
  });
  expect(await screen.findByRole("link", { name: "All plans" })).toHaveAttribute("href", "/plans");
});

test("while one change is being undone, the others cannot be", async () => {
  const user = userEvent.setup();
  open([revision(1, []), revision(2, ["p1"]), revision(3, ["w-b"])], {
    "GET /api/v1/plans/plan-1/revisions/rev-3/conflicts": () => new Promise<Response>(() => {}) as never,
  });
  const first = await screen.findByRole("button", { name: /Undo: You changed Day B/ });
  await user.click(first);
  expect(first).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("button", { name: /Undo: You changed Barbell Squat/ })).toBeDisabled();
});
