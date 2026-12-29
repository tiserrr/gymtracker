// The plan's and a workout's settings as grouped rows: every control is there and saves at once.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderScreen, stubFetch } from "../../test/render";
import { applyOps, type PlanDocument } from "./ops";
import { PlanProvider } from "./planContext";
import { PlanSettings, WorkoutSettings } from "./PlanSettings";
import type { PlanIntent } from "./usePlanMutation";

const document: PlanDocument = {
  name: "Invented plan",
  notes: "",
  schedule: "weekdays",
  workouts: [{ id: "w-a", name: "Day A", notes: "", weekday: 0, sections: [{ id: "s-a", name: null, items: [] }] }],
};

function show(ui: React.ReactNode) {
  stubFetch({});
  const saved: PlanDocument[] = [];
  const change = async (intent: PlanIntent) => {
    saved.push(applyOps(document, intent(document)));
    return null;
  };
  const plan = {
    id: "plan-1",
    is_active: true,
    revision_id: "rev-1",
    followed_since: null,
    workouts_done: 0,
    unseen_agent_changes: [],
    document,
    prediction: { sets_by_muscle: {}, week_total_s: 0, workouts: {} },
  };
  renderScreen(
    <PlanProvider
      value={{ plan, change, units: "kg", nameOf: (s) => s, exerciseOf: () => undefined, figures: new Map() }}
    >
      {ui}
    </PlanProvider>,
  );
  return saved;
}

test("the plan's settings are grouped rows", async () => {
  show(<PlanSettings />);
  expect(await screen.findByRole("heading", { name: "Plan settings" })).toBeVisible();
  for (const name of ["Schedule", "Start date", "Deload", "Substitutions", "Notes"]) {
    const group = screen.getByRole("region", { name });
    expect(group.querySelector(".grouped .row, .grouped.row, .grouped")).not.toBeNull();
  }
  expect(within(screen.getByRole("region", { name: "Schedule" })).getByRole("group", { name: "Day of the week for Day A" })).toBeVisible();
});

test("each control saves at once", async () => {
  const user = userEvent.setup();
  const saved = show(<PlanSettings />);
  await user.type(await screen.findByRole("textbox", { name: "Plan name" }), " two{Enter}");
  await user.click(screen.getByRole("radio", { name: "Rotation" }));
  await user.click(screen.getByRole("switch", { name: "A lighter week every few weeks" }));
  await user.click(screen.getByRole("button", { name: "Wednesday" }));
  expect(saved.map((d) => [d.name, d.schedule, d.deload?.every_weeks, d.workouts![0]!.weekday])).toEqual([
    ["Invented plan two", "weekdays", undefined, 0],
    ["Invented plan", "rotation", undefined, 0],
    ["Invented plan", "weekdays", 7, 0],
    ["Invented plan", "weekdays", undefined, 2],
  ]);
});

test("a workout's settings are grouped rows with every control", async () => {
  const onRemove = vi.fn();
  const user = userEvent.setup();
  show(<WorkoutSettings workout={document.workouts![0]!} onRemove={onRemove} />);
  expect(await screen.findByRole("textbox", { name: "Workout name" })).toBeVisible();
  for (const name of ["Day of the week", "Sections", "Workout notes"]) {
    expect(screen.getByRole("region", { name }).querySelector(".grouped")).not.toBeNull();
  }
  await user.click(screen.getByRole("button", { name: "Remove workout" }));
  expect(onRemove).toHaveBeenCalled();
});
