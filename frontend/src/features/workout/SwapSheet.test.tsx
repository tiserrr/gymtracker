// Swapping an exercise (spec §9.3 of the first spec, picture swap-phone): a sheet with Cancel,
// "Instead of …", one row per substitute with its photo, picked once. Invented data.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { exerciseSummary } from "../../test/workoutFixtures";
import { SwapSheet } from "./SwapSheet";

function renderSwap(substitutes = [exerciseSummary("leg_press", "Leg press")]) {
  const onPick = vi.fn();
  const onCancel = vi.fn();
  render(
    <SwapSheet
      name="Romanian deadlift"
      substitutes={substitutes}
      onPick={onPick}
      onCancel={onCancel}
    />,
  );
  return { onPick, onCancel };
}

test("a sheet named Swap: instead of the exercise, for this workout only", () => {
  renderSwap();
  const sheet = screen.getByRole("dialog", { name: "Swap" });
  expect(within(sheet).getByRole("heading", { name: "Instead of Romanian deadlift" })).toBeVisible();
  expect(within(sheet).getByText("For this workout only. Sets you logged stay.")).toBeVisible();
});

test("each substitute is a row with its photo; one held on one side says so", async () => {
  const user = userEvent.setup();
  const row = { ...exerciseSummary("dumbbell_row", "Dumbbell row"), is_unilateral: true };
  const { onPick } = renderSwap([exerciseSummary("leg_press", "Leg press"), row]);

  const sheet = screen.getByRole("dialog", { name: "Swap" });
  expect(sheet.querySelectorAll(".photo")).toHaveLength(2);
  expect(within(sheet).getByRole("button", { name: /Dumbbell row/ })).toHaveTextContent(
    "One side at a time",
  );
  await user.click(within(sheet).getByRole("button", { name: "Leg press" }));
  expect(onPick).toHaveBeenCalledWith("leg_press");
});

test("a substitute is picked once, also when tapped twice", () => {
  const { onPick } = renderSwap();
  const button = screen.getByRole("button", { name: "Leg press" });
  act(() => {
    button.click();
    button.click();
  });
  expect(onPick).toHaveBeenCalledTimes(1);
});

test("Cancel goes back without a swap", async () => {
  const user = userEvent.setup();
  const { onPick, onCancel } = renderSwap();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onPick).not.toHaveBeenCalled();
});

test("with no substitutes it says so", () => {
  renderSwap([]);
  expect(screen.getByText("No substitutes for this exercise.")).toBeVisible();
});
