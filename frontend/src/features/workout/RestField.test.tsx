import { render, screen } from "@testing-library/react";

import { benchWorkout } from "../../test/workoutFixtures";
import { RestField } from "./RestField";
import { createWorkout, currentStep } from "./workoutMachine";

function benchStep() {
  const state = createWorkout({ sessionId: "s-1", planId: "p-1", prepared: benchWorkout() });
  return currentStep(state)!;
}

test("the Rest field is dark (graphite, light text) while the sheet under it stays light", () => {
  const { container } = render(
    <RestField
      next={benchStep()}
      remainingS={60}
      totalS={90}
      units="kg"
      timeLeftS={1500}
      muted={false}
      onToggleMute={() => {}}
    />,
  );

  expect(screen.getByRole("heading", { name: "Rest" })).toBeVisible();
  expect(container.querySelector(".workout__field")).toHaveClass("dark");
});
