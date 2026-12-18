// Swapping an exercise (spec §9.3 of the first spec, picture swap-phone): a sheet with Cancel,
// "Instead of …", one row per substitute with its photo, picked once. Invented data.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { substitute } from "../../test/workoutFixtures";
import { SwapSheet } from "./SwapSheet";

function renderSwap(substitutes = [substitute("leg_press", "Leg press")]) {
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

test("each substitute is a row with its photo and, under its name, why it suits", async () => {
  const user = userEvent.setup();
  const { onPick } = renderSwap([
    substitute("leg_press", "Leg press", "When your lower back needs a day off"),
    substitute("barbell_squat", "Barbell squat"),
  ]);

  const sheet = screen.getByRole("dialog", { name: "Swap" });
  expect(sheet.querySelectorAll(".photo")).toHaveLength(2);
  const leg = within(sheet).getByRole("button", { name: /Leg press/ });
  expect(within(leg).getByText("When your lower back needs a day off")).toHaveClass("row__detail");
  // No reason known: the name alone.
  expect(within(sheet).getByRole("button", { name: "Barbell squat" })).toBeInTheDocument();
  await user.click(leg);
  expect(onPick).toHaveBeenCalledWith("leg_press");
});

test("a lift done one side at a time says so when there is no reason", () => {
  renderSwap([
    { ...substitute("dumbbell_row", "Dumbbell row"), is_unilateral: true },
    { ...substitute("lunge", "Lunge", "Kinder on the knees"), is_unilateral: true },
  ]);
  expect(screen.getByRole("button", { name: /Dumbbell row/ })).toHaveTextContent(
    "One side at a time",
  );
  expect(screen.getByRole("button", { name: /Lunge/ })).toHaveTextContent("Kinder on the knees");
});

test("a substitute is picked once, also when tapped twice", () => {
  const { onPick } = renderSwap();
  const button = screen.getByRole("button", { name: /Leg press/ });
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
