// The Lift screen (spec §4.1, pictures lift-*): what is always there, the lines that appear only
// when they apply, the plate, the figures and the desktop keys. Invented lifts and figures.
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { components } from "../../api/schema";
import { syncNow } from "../../offline/sync";
import { fakeMe, renderScreen } from "../../test/render";
import {
  exerciseItem,
  exerciseSummary,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import { LiftField } from "./LiftField";
import {
  createWorkout,
  currentStep,
  type PreparedWorkout,
  reduce,
  type WorkoutState,
} from "./workoutMachine";
import { saveChange } from "./workoutStore";

type PreparedItem = components["schemas"]["PreparedItem"];

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const RDL = "romanian_deadlift";
const TOTALS = { workouts: 40, sets: 700, volume_kg: "5000.000" };
/** 42 minutes predicted for the whole lift, so the screen says "42 min left". */
const PREDICTION = { total_s: 2520, by_item: { "i-rdl": 2520 }, by_section: {} };

const lastSet = (set_index: number, kg: string, reps: number) => ({
  set_index,
  kg,
  reps,
  side: null,
  duration_s: null,
  distance_m: null,
  pain: null,
});

/**
 * Romanian deadlift, 3 sets: started at 62.5 kg, best 75 kg, so the next plate is 80 kg, half
 * way from the 70 kg plate. Last time 75 × 7; today suggested 75 × 8.
 */
function rdl(item: Partial<PreparedItem> = {}) {
  return prepared(
    [exerciseItem("i-rdl", RDL, [repsSet("p1", 90), repsSet("p2", 90), repsSet("p3", 90)])],
    [
      preparedItem("i-rdl", RDL, "Romanian deadlift", {
        marks: {
          start_kg: "62.500",
          left_kg: "75.000",
          right_kg: "75.000",
          reps: null,
          seconds: null,
          meters: null,
          sessions: 3,
        },
        last: { date: "2026-12-07", sets: [0, 1, 2].map((i) => lastSet(i, "75.000", 7)) },
        suggestion: { reason: "same_more_reps", sets: [0, 1, 2].map(() => ({ kg: "75.000", reps: 8 })) },
        ...item,
      }),
    ],
    { totals: TOTALS, prediction: PREDICTION },
  );
}

function begin(workout: PreparedWorkout): WorkoutState {
  return reduce(createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: workout }), { type: "START" }, T0);
}

interface Options {
  units?: "kg" | "lb";
  healthConsent?: boolean;
  keys?: boolean;
}

function renderLift(state: WorkoutState, options: Options = {}) {
  const onAdjust = vi.fn();
  const onSetDone = vi.fn();
  const onAllSets = vi.fn();
  const onAddSet = vi.fn();
  const onRemoveSet = vi.fn();
  const view = renderScreen(
    <LiftField
      state={state}
      step={currentStep(state)!}
      units={options.units ?? "kg"}
      healthConsent={options.healthConsent ?? false}
      keys={options.keys ?? true}
      onAdjust={onAdjust}
      onSetDone={onSetDone}
      onAllSets={onAllSets}
      onAddSet={onAddSet}
      onRemoveSet={onRemoveSet}
    />,
  );
  return { ...view, onAdjust, onSetDone, onAllSets, onAddSet, onRemoveSet };
}

/** The lines that appear only when they apply (spec §4.1). */
const ONLY_WHEN = [
  /side/,
  /Warm-up/,
  /^With /,
  "Same weight as last time: you noted pain then.",
  "Deload week: same weight, fewer sets.",
  "Not synced yet",
  "This beats it",
  "Type your warm-up weight.",
];

test("no predicted time left: the minutes are left out, never 0 min left (spec §1)", async () => {
  renderLift(begin({ ...rdl(), prediction: { total_s: 0, by_item: {}, by_section: {} } }));

  expect(await screen.findByRole("link", { name: "Leave workout" })).toBeVisible();
  expect(screen.queryByText(/min left/)).not.toBeInTheDocument();
});

test("always there: leave, minutes left, name, set, plate, figures, last time, All sets, Set done", async () => {
  const { container } = renderLift(begin(rdl()));

  expect(await screen.findByRole("link", { name: "Leave workout" })).toBeVisible();
  expect(screen.getByText("42 min left")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Romanian deadlift" })).toBeVisible();
  expect(screen.getByText("Set 1 of 3")).toBeVisible();
  expect(screen.getByRole("img", { name: "Romanian deadlift, 80 kg plate, 5 kg to go" })).toBeVisible();
  expect(screen.getByLabelText("weight")).toHaveValue("75");
  expect(screen.getByLabelText("reps")).toHaveValue("8");
  expect(screen.getByText("Last time 75 × 7")).toBeVisible();
  expect(screen.getByRole("button", { name: "All sets" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Set done" })).toBeVisible();
  // One primary per screen (spec §2.4): Set done.
  expect(container.querySelectorAll(".button--primary")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Set done" })).toHaveClass("button--primary");
});

test("the plate on the lift screen says NEXT PLATE, so nobody loads that weight by mistake", async () => {
  const { container } = renderLift(begin(rdl()));
  await screen.findByText("Set 1 of 3");

  const lettering = [...container.querySelectorAll("textPath")].map((p) => p.textContent);
  expect(lettering).toEqual(["NEXT PLATE", "80 KG"]);
});

test("the lines that only sometimes apply are left out of an ordinary set", async () => {
  // Today repeats last time exactly: nothing beaten, nothing held, nothing waiting to sync.
  const plain = rdl({
    suggestion: { reason: "increase", sets: [0, 1, 2].map(() => ({ kg: "75.000", reps: 7 })) },
  });
  renderLift(begin(plain), { healthConsent: true });
  await screen.findByText("Set 1 of 3");

  for (const line of ONLY_WHEN) expect(screen.queryByText(line)).not.toBeInTheDocument();
});

test("Leave workout goes back to Today", async () => {
  const user = userEvent.setup();
  renderLift(begin(rdl()));

  await user.click(await screen.findByRole("link", { name: "Leave workout" }));

  expect(await screen.findByText("Home marker")).toBeVisible();
});

test("All sets and Set done call the screen", async () => {
  const user = userEvent.setup();
  const { onAllSets, onSetDone } = renderLift(begin(rdl()));

  await user.click(await screen.findByRole("button", { name: "All sets" }));
  await user.click(screen.getByRole("button", { name: "Set done" }));

  expect(onAllSets).toHaveBeenCalledTimes(1);
  expect(onSetDone).toHaveBeenCalledTimes(1);
});

test("one side at a time says 'Right side' and 'Set 2 of 3, left is next'; the second side 'Left side' and 'Set 2 of 3'", async () => {
  const each = (id: string) => repsSet(id, 45, { side: "each" });
  const workout = prepared(
    [exerciseItem("i-row", "one_arm_row", [each("p1"), each("p2"), each("p3")])],
    [preparedItem("i-row", "one_arm_row", "One-arm row")],
  );
  const log = (state: WorkoutState, setId: string, at: number) =>
    reduce(reduce(state, { type: "SET_DONE", setId }, at), { type: "REST_SKIP" }, at + 1);
  const second = log(log(begin(workout), "r1", T0 + 1_000), "l1", T0 + 2_000);
  const { unmount } = renderLift(second);
  expect(await screen.findByText("Right side")).toBeVisible();
  expect(screen.getByText("Set 2 of 3, left is next")).toBeVisible();
  unmount();

  const left = log(second, "r2", T0 + 3_000);
  const { unmount: gone } = renderLift(left);
  expect(await screen.findByText("Left side")).toBeVisible();
  expect(screen.getByText("Set 2 of 3")).toBeVisible();
  gone();

  // The right side taken out again after the left was done: nothing follows it.
  const both = log(left, "l2", T0 + 4_000);
  renderLift(reduce(both, { type: "SET_REMOVE", setId: "r2" }, T0 + 5_000));
  expect(await screen.findByText("Right side")).toBeVisible();
  expect(screen.getByText("Set 2 of 3")).toBeVisible();
});

const fewer = () => screen.queryByRole("button", { name: "One set fewer" });
const more = () => screen.queryByRole("button", { name: "One set more" });

test("− Set and + Set stand beside the set line, one tap each", async () => {
  const user = userEvent.setup();
  const { onAddSet, onRemoveSet } = renderLift(begin(rdl()));
  await screen.findByText("Set 1 of 3");

  await user.click(more()!);
  await user.click(fewer()!);
  expect(onAddSet).toHaveBeenCalledTimes(1);
  expect(onRemoveSet).toHaveBeenCalledTimes(1);
});

test("they are not shown on a warm-up set", async () => {
  renderLift(begin(rdl({ warmups: [{ kg: "40.000", reps: 8 }] })));
  await screen.findByText("Warm-up 1 of 1");
  expect(fewer()).not.toBeInTheDocument();
  expect(more()).not.toBeInTheDocument();
});

test("− Set is off once the last round has a logged set; + Set is off at 20 rounds", async () => {
  const started = begin(supersetWorkout(1));
  const { unmount } = renderLift(started);
  await screen.findByText("With Lateral raise");
  expect(fewer()).toBeEnabled(); // it skips, with one round and nothing logged
  unmount();

  const { unmount: gone } = renderLift(reduce(started, { type: "SET_DONE", setId: "a1" }, T0 + 1_000));
  await screen.findByText("With Face pull");
  expect(fewer()).toBeDisabled();
  expect(more()).toBeEnabled();
  gone();

  renderLift(begin(supersetWorkout(20)));
  await screen.findByText("Set 1 of 20");
  expect(more()).toBeDisabled();
});

test("a warm-up set says so and shows the sets done plate", async () => {
  const workout = rdl({ warmups: [{ kg: "40.000", reps: 8 }, { kg: "60.000", reps: 5 }] });
  const { container } = renderLift(begin(workout));

  expect(await screen.findByText("Warm-up 1 of 2")).toBeVisible();
  expect(screen.getByRole("img", { name: "0 of 3 sets done" })).toBeVisible();
  const lettering = [...container.querySelectorAll("textPath")].map((p) => p.textContent);
  expect(lettering).toEqual(["SETS DONE", "0 / 3"]);
});

test("a superset names the partner, unless it is skipped", async () => {
  const state = begin(supersetWorkout());
  const { unmount } = renderLift(state);
  // The picture's words (lift-sets-superset-phone), with the name as stored (ruling R9).
  expect(await screen.findByText("Set 1 of 3")).toBeVisible();
  expect(screen.getByText("With Lateral raise")).toBeVisible();
  unmount();

  renderLift(reduce(state, { type: "SKIP_ITEM", itemId: "m-b" }, T0 + 1_000));
  expect(await screen.findByText("Set 1 of 3")).toBeVisible();
  expect(screen.queryByText(/^With /)).not.toBeInTheDocument();
});

test("a warm-up with no weight yet says it is the first time and asks for the weight", async () => {
  // First session, no starting weight in the plan: the server sends the warm-up's reps only.
  const first = rdl({
    marks: null,
    last: null,
    suggestion: { reason: "no_history", sets: [0, 1, 2].map(() => ({ kg: null, reps: 8 })) },
    warmups: [{ kg: null, reps: 10 }],
  });
  renderLift(begin(first));

  expect(await screen.findByText("Warm-up 1 of 1")).toBeVisible();
  expect(screen.getByText("First time for this lift")).toBeVisible();
  expect(screen.getByText("Type your warm-up weight.")).toBeVisible();
});

test("a warm-up of a lift done before neither asks for a weight nor says first time", async () => {
  renderLift(begin(rdl({ warmups: [{ kg: "30.000", reps: 10 }] })));

  expect(await screen.findByText("Warm-up 1 of 1")).toBeVisible();
  expect(screen.queryByText("First time for this lift")).not.toBeInTheDocument();
  expect(screen.queryByText("Type your warm-up weight.")).not.toBeInTheDocument();
});

test("a weight held because of pain says why, only with health consent, on a plain plate", async () => {
  const held = rdl({ suggestion: { reason: "hold_pain", sets: [0, 1, 2].map(() => ({ kg: "75.000", reps: 7 })) } });
  const { container, unmount } = renderLift(begin(held), { healthConsent: true });

  expect(await screen.findByText("Same weight as last time: you noted pain then.")).toBeVisible();
  // A held lift has no goal (spec §5.3): a plain plate, no lettering, a neutral text equivalent.
  expect(container.querySelectorAll("textPath")).toHaveLength(0);
  expect(screen.getByRole("img", { name: "No new plate this time" })).toBeVisible();
  unmount();

  renderLift(begin(held), { healthConsent: false });
  await screen.findByText("Set 1 of 3");
  expect(screen.queryByText(/pain/i)).not.toBeInTheDocument();
  // Every plate has a text equivalent (spec §2.5), one that does not tell of pain.
  expect(screen.getByRole("img", { name: "No new plate this time" })).toBeVisible();
});

test("a deload week's weight says why", async () => {
  const deload = rdl({ suggestion: { reason: "deload", sets: [0, 1].map(() => ({ kg: "75.000", reps: 7 })) } });
  renderLift(begin(deload));

  expect(await screen.findByText("Deload week: same weight, fewer sets.")).toBeVisible();
});

test("sets waiting without signal say Not synced yet", async () => {
  const state = begin(rdl());
  await saveChange(null, state);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  await syncNow();

  renderLift(state);

  expect(await screen.findByText("Not synced yet")).toBeVisible();
});

/** A save of this workout that the phone's storage refuses. */
async function failedSave(state: WorkoutState) {
  const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await act(() => saveChange(null, state).catch(() => undefined));
  full.mockRestore();
}

test("another workout's failed save says nothing here", async () => {
  await failedSave({ ...begin(rdl()), sessionId: "s-other" });
  renderLift(begin(rdl()));
  await screen.findByText("Set 1 of 3");

  expect(screen.queryByText("Could not save on this phone")).not.toBeInTheDocument();
});

test("a failed save shows its message and keeps the figures", async () => {
  const state = begin(rdl());
  renderLift(state);
  await screen.findByText("Set 1 of 3");

  await failedSave(state);

  expect(screen.getByText("Could not save on this phone")).toBeVisible();
  expect(screen.getByLabelText("weight")).toHaveValue("75");
  expect(screen.getByLabelText("reps")).toHaveValue("8");
});

test("figures better than last time's same set say This beats it", async () => {
  renderLift(begin(rdl()));

  expect(await screen.findByText("This beats it")).toBeVisible();
});

test("a lift never done before says so instead of last time", async () => {
  renderLift(begin(rdl({ last: null, marks: null })));

  expect(await screen.findByText("First time for this lift")).toBeVisible();
});

test("a timed lift shows seconds and the sets done plate", async () => {
  const plank = prepared(
    [
      exerciseItem("i-plank", "side_plank", [
        repsSet("p1", 45, { target: { kind: "time", min_s: 40, max_s: 40 }, weight_kg: null }),
        repsSet("p2", 45, { target: { kind: "time", min_s: 40, max_s: 40 }, weight_kg: null }),
      ]),
    ],
    [
      preparedItem("i-plank", "side_plank", "Side plank", {
        exercise: { ...exerciseSummary("side_plank", "Side plank", "time"), equipment: "body only" },
        last: {
          date: "2026-12-07",
          sets: [0, 1].map((set_index) => ({ ...lastSet(set_index, "0", 0), kg: null, reps: null, duration_s: 35 })),
        },
      }),
    ],
    { totals: TOTALS },
  );
  const { container } = renderLift(begin(plank));

  expect(await screen.findByLabelText("seconds")).toHaveValue("35");
  expect(container.querySelector(".stepper__unit")).toHaveTextContent("seconds");
  expect(screen.queryByLabelText("weight")).not.toBeInTheDocument();
  expect(screen.getByText("Last time 35 s")).toBeVisible();
  const lettering = [...container.querySelectorAll("textPath")].map((p) => p.textContent);
  expect(lettering).toEqual(["SETS DONE", "0 / 2"]);
});

describe("keys on the desktop", () => {
  test("Enter is Set done; up and down change the weight; Shift with them the reps", async () => {
    const { onSetDone, onAdjust } = renderLift(begin(rdl()));
    await screen.findByText("Set 1 of 3");

    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(onSetDone).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.body, { key: "ArrowUp" });
    expect(onAdjust).toHaveBeenLastCalledWith("kg", "77.500");
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    expect(onAdjust).toHaveBeenLastCalledWith("kg", "72.500");
    fireEvent.keyDown(document.body, { key: "ArrowUp", shiftKey: true });
    expect(onAdjust).toHaveBeenLastCalledWith("reps", 9);
    fireEvent.keyDown(document.body, { key: "ArrowDown", shiftKey: true });
    expect(onAdjust).toHaveBeenLastCalledWith("reps", 7);
  });

  test("a pound user steps in pounds", async () => {
    const { onAdjust } = renderLift(begin(rdl()), { units: "lb" });
    await screen.findByText("Set 1 of 3");

    fireEvent.keyDown(document.body, { key: "ArrowUp" });

    // 75 kg shows as 165.3 lb; one 5 lb step up is 170.3 lb.
    expect(onAdjust).toHaveBeenLastCalledWith("kg", "77.247");
  });

  test("keys do nothing while a field has focus", async () => {
    const { onSetDone, onAdjust } = renderLift(begin(rdl()));
    const weight = await screen.findByLabelText("weight");

    fireEvent.keyDown(weight, { key: "Enter" });
    fireEvent.keyDown(weight, { key: "ArrowUp" });

    expect(onSetDone).not.toHaveBeenCalled();
    expect(onAdjust).not.toHaveBeenCalled();
  });

  test("after a click on + the arrows still change the weight, and Enter is Set done", async () => {
    const user = userEvent.setup();
    const { onSetDone, onAdjust } = renderLift(begin(rdl()));

    await user.click(await screen.findByRole("button", { name: "More weight" }));
    await user.keyboard("{ArrowUp}");
    expect(onAdjust).toHaveBeenCalledTimes(2);
    expect(onAdjust).toHaveBeenLastCalledWith("kg", "77.500");

    await user.keyboard("{Enter}");
    expect(onSetDone).toHaveBeenCalledTimes(1);
    // Enter did not press the focused + again.
    expect(onAdjust).toHaveBeenCalledTimes(2);
  });

  test("a button reached with Tab keeps Enter for itself", async () => {
    const user = userEvent.setup();
    const { onSetDone, onAllSets } = renderLift(begin(rdl()));
    const allSets = await screen.findByRole("button", { name: "All sets" });

    while (document.activeElement !== allSets) await user.tab();
    await user.keyboard("{Enter}");

    expect(onAllSets).toHaveBeenCalledTimes(1);
    expect(onSetDone).not.toHaveBeenCalled();
  });

  test("Set done names its key", async () => {
    renderLift(begin(rdl()));

    expect(await screen.findByRole("button", { name: "Set done" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Enter",
    );
  });

  test("keys do nothing while something covers the screen", async () => {
    const { onSetDone } = renderLift(begin(rdl()), { keys: false });
    await screen.findByText("Set 1 of 3");

    fireEvent.keyDown(document.body, { key: "Enter" });

    expect(onSetDone).not.toHaveBeenCalled();
  });

  test("the keys are written under the buttons", async () => {
    renderLift(begin(rdl()));

    expect(
      await screen.findByText("Enter: set done. Up and down: weight. Shift with them: reps."),
    ).toBeInTheDocument();
  });
});

test("the steppers have accessible names and move by the user's step", async () => {
  const user = userEvent.setup();
  const { onAdjust } = renderLift(begin(rdl()));

  await user.click(await screen.findByRole("button", { name: "More weight" }));
  expect(onAdjust).toHaveBeenLastCalledWith("kg", "77.500");
  await user.click(screen.getByRole("button", { name: "Fewer reps" }));
  expect(onAdjust).toHaveBeenLastCalledWith("reps", 7);
  expect(screen.getByRole("button", { name: "Less weight" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More reps" })).toBeVisible();
});

test("a pound user who logged 135 lb is prefilled with 135 lb again", async () => {
  // Plan 1 Review Focus 3: the server repeats the logged kg exactly (61.235 kg = 135 lb).
  const workout = rdl({
    last: { date: "2026-12-07", sets: [0, 1, 2].map((i) => lastSet(i, "61.235", 8)) },
    suggestion: { reason: "same_more_reps", sets: [0, 1, 2].map(() => ({ kg: "61.235", reps: 9 })) },
  });
  renderLift(begin(workout), { units: "lb" });

  expect(await screen.findByLabelText("weight")).toHaveValue("135");
  expect(screen.getByText("Last time 135 × 8")).toBeVisible();
});
