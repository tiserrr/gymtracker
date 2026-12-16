import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { json, renderScreen, stubFetch } from "../../test/render";
import { PlanList } from "./PlanList";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";
const plan = {
  id: PLAN_ID,
  is_active: true,
  revision_id: "00000000-0000-4000-8000-0000000000aa",
  prediction: { sets_by_muscle: {}, week_total_s: 3600, workouts: {} },
  document: { name: "Test plan", notes: "", schedule: "weekdays", workouts: [] },
};

test("a plan is deleted after confirming; logged workouts are said to stay", async () => {
  const user = userEvent.setup();
  let deleted = false;
  stubFetch({
    "GET /api/v1/plans": () => json(deleted ? [] : [plan]),
    [`DELETE /api/v1/plans/${PLAN_ID}`]: () => {
      deleted = true;
      return new Response(null, { status: 204 });
    },
  });
  renderScreen(<PlanList />);

  await user.click(await screen.findByRole("button", { name: "Delete Test plan" }));
  expect(screen.getByRole("alertdialog", { name: "Delete Test plan?" })).toHaveTextContent(
    "Workouts you logged with it stay in your progress.",
  );
  expect(deleted).toBe(false);
  await user.click(screen.getByRole("button", { name: "Delete plan" }));

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Deleted Test plan"));
  expect(screen.getByRole("heading", { name: "No plan yet" })).toBeVisible();
});
