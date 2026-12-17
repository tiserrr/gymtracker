import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { benchWorkout } from "../../test/workoutFixtures";
import { SetsSheet } from "./SetsSheet";
import { createWorkout, reduce, type WorkoutState } from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function restingAfterWarmup(): WorkoutState {
  const prepared = benchWorkout({ warmups: [{ kg: "20.000", reps: 10 }] });
  let state = createWorkout({ sessionId: "s-1", planId: "p-1", prepared });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  return state;
}

function renderSheet(state: WorkoutState, healthConsent: boolean, onEvent = vi.fn()) {
  render(<SetsSheet state={state} units="kg" healthConsent={healthConsent} onEvent={onEvent} />);
  return onEvent;
}

test("shows each set with last time and today, warm-ups labelled", () => {
  renderSheet(restingAfterWarmup(), false);

  const table = screen.getByRole("table");
  const rows = within(table).getAllByRole("row");
  expect(
    within(rows[0]!)
      .getAllByRole("columnheader")
      .map((c) => c.textContent),
  ).toEqual(["Set", "Last time", "Today"]);
  expect(rows[1]).toHaveTextContent("Warm-up");
  expect(rows[1]).toHaveTextContent("20 kg × 10");
  expect(rows[2]).toHaveTextContent("50 kg × 10");
  expect(rows[2]).toHaveTextContent("Up next");
});

test("the pain control is hidden without consent", () => {
  renderSheet(restingAfterWarmup(), false);
  expect(screen.queryByLabelText(/Pain/)).not.toBeInTheDocument();
});

test("with consent, pain can be logged for the set just done", async () => {
  const user = userEvent.setup();
  const onEvent = renderSheet(restingAfterWarmup(), true);

  await user.selectOptions(screen.getByLabelText(/Pain/), "3");
  expect(onEvent).toHaveBeenCalledWith({ type: "SET_PAIN", setId: "set-1", value: 3 });
});

test("rest offers +30 sec and Skip rest; Set done is on the Lift screen only", async () => {
  const user = userEvent.setup();
  const onEvent = renderSheet(restingAfterWarmup(), false);

  await user.click(screen.getByRole("button", { name: "+30 sec" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "REST_ADD_30" });
  await user.click(screen.getByRole("button", { name: "Skip rest" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "REST_SKIP" });
  expect(screen.queryByRole("button", { name: "Set done" })).not.toBeInTheDocument();
});

test("rest has no primary button, and its two buttons are the workout height (spec §2.4)", () => {
  const { container } = render(
    <SetsSheet state={restingAfterWarmup()} units="kg" healthConsent={false} onEvent={vi.fn()} />,
  );
  expect(container.querySelector(".button--primary")).toBeNull();
  for (const name of ["+30 sec", "Skip rest"]) {
    expect(screen.getByRole("button", { name })).toHaveClass("button--workout");
  }
});

test("Finish workout asks first; Keep going goes back, Finish ends the workout", async () => {
  const user = userEvent.setup();
  const onEvent = renderSheet(restingAfterWarmup(), false);

  await user.click(screen.getByRole("button", { name: "Finish workout" }));
  expect(screen.getByText("Finish now? Sets not logged yet are marked skipped.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Keep going" }));
  expect(onEvent).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Finish workout" }));
  await user.click(screen.getByRole("button", { name: "Finish" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "FINISH" });
});
