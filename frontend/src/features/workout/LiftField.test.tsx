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

test("the Lift field is dark (graphite, light text) while the sheet under it stays light", () => {
  const { container } = render(
    <LiftField step={benchStep()} units="kg" timeLeftS={1500} onAdjust={() => {}} />,
  );

  expect(container.querySelector(".workout__field")).toHaveClass("dark");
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

test("a pound user who logged 135 lb is prefilled with 135 lb again", () => {
  // Review Focus 3: the server repeats the logged kg exactly (61.235 kg = 135 lb).
  const last = (reps: number, set_index: number) => ({
    set_index,
    kg: "61.235",
    reps,
    side: null,
    duration_s: null,
    distance_m: null,
    pain: null,
  });
  const prepared = benchWorkout({
    last: { date: "2026-12-07", sets: [8, 8, 8].map(last) },
    suggestion: {
      reason: "same_more_reps",
      sets: [1, 2, 3].map(() => ({ kg: "61.235", reps: 9 })),
    },
  });
  const step = currentStep(createWorkout({ sessionId: "s-1", planId: "p-1", prepared }))!;
  render(<LiftField step={step} units="lb" timeLeftS={1500} onAdjust={() => {}} />);

  expect(screen.getByLabelText("weight")).toHaveValue("135");
  expect(screen.getByText("1 rep more than last time")).toBeVisible();
});

function heldStep(reason: "hold_pain" | "deload") {
  const prepared = benchWorkout({
    suggestion: { reason, sets: [1, 2, 3].map(() => ({ kg: "50.000", reps: 10 })) },
  });
  return currentStep(createWorkout({ sessionId: "s-1", planId: "p-1", prepared }))!;
}

test("a weight held because of pain says why (spec 9.5)", () => {
  render(
    <LiftField
      step={heldStep("hold_pain")}
      units="kg"
      healthConsent
      timeLeftS={1500}
      onAdjust={() => {}}
    />,
  );

  expect(screen.getByText("Same weight as last time: you noted pain then.")).toBeVisible();
});

test("without health consent the pain reason is never shown", () => {
  render(
    <LiftField
      step={heldStep("hold_pain")}
      units="kg"
      healthConsent={false}
      timeLeftS={1500}
      onAdjust={() => {}}
    />,
  );

  expect(screen.queryByText(/pain/i)).not.toBeInTheDocument();
});

test("a deload week's weight says why", () => {
  render(
    <LiftField
      step={heldStep("deload")}
      units="kg"
      healthConsent={false}
      timeLeftS={1500}
      onAdjust={() => {}}
    />,
  );

  expect(screen.getByText("Deload week: same weight, fewer sets.")).toBeVisible();
});

test("an ordinary suggestion gives no reason line", () => {
  render(
    <LiftField step={benchStep()} units="kg" healthConsent timeLeftS={1500} onAdjust={() => {}} />,
  );

  expect(screen.queryByText(/pain|deload/i)).not.toBeInTheDocument();
});
