import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { benchWorkout } from "../../test/workoutFixtures";
import { LiftField } from "./LiftField";
import { createWorkout, currentStep } from "./workoutMachine";

function benchStep() {
  const state = createWorkout({ sessionId: "s-1", planId: "p-1", prepared: benchWorkout() });
  return currentStep(state)!;
}

test("the Lift field compares today's set with last time in words", () => {
  render(<LiftField step={benchStep()} units="kg" timeLeftS={1500} onAdjust={() => {}} />);

  expect(screen.getByRole("heading", { name: "Lift" })).toBeVisible();
  expect(screen.getByText("Set 1 of 3")).toBeVisible();
  expect(screen.getByLabelText("weight")).toHaveValue("52.5");
  expect(screen.getByText("2.5 kg more than last time")).toBeVisible();
});

test("the steppers have accessible names and move by the user's step", async () => {
  const user = userEvent.setup();
  const onAdjust = vi.fn();
  render(<LiftField step={benchStep()} units="kg" timeLeftS={1500} onAdjust={onAdjust} />);

  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(onAdjust).toHaveBeenLastCalledWith("kg", "55.000");
  await user.click(screen.getByRole("button", { name: "Fewer reps" }));
  expect(onAdjust).toHaveBeenLastCalledWith("reps", 7);
  expect(screen.getByRole("button", { name: "Less weight" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More reps" })).toBeVisible();
});

test("a pound user sees pounds and steps in pounds", async () => {
  const user = userEvent.setup();
  const onAdjust = vi.fn();
  render(<LiftField step={benchStep()} units="lb" timeLeftS={1500} onAdjust={onAdjust} />);

  expect(screen.getByLabelText("weight")).toHaveValue("115.7");
  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(onAdjust).toHaveBeenLastCalledWith("kg", "54.749");
});
