// Adjust today (pictures adjust-today-phone, adjust-during-phone): body parts, switches, swap and
// add, the time, and what is handed on. Invented data.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { rememberUser } from "../../offline/db";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import {
  exerciseItem,
  exerciseSummary,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import { AdjustSheet } from "./AdjustSheet";
import { createWorkout, type PreparedWorkout, reduce, type WorkoutState } from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const MIN = 60;

/** Warm-up (6 min), squat (22), a superset for the shoulders (20), side plank (10): 58 min. */
function day({ warmup = true } = {}): PreparedWorkout {
  const superset = supersetWorkout();
  const group = superset.session_template.workout.sections![0]!.items![0]!;
  const lift = (slug: string, name: string, muscle: string) => ({
    exercise: { ...exerciseSummary(slug, name), primary_muscles: [muscle] },
  });
  const base = prepared(
    [
      exerciseItem("i-squat", "squat", [1, 2, 3].map((i) => repsSet(`s${i}`, 90))),
      group as never,
      exerciseItem("i-plank", "side_plank", [1, 2].map((i) => repsSet(`k${i}`, 60, { side: "each" }))),
    ],
    [
      preparedItem("i-squat", "squat", "Squat", lift("squat", "Squat", "quadriceps")),
      preparedItem("m-a", "face_pull", "Face pull", lift("face_pull", "Face pull", "shoulders")),
      preparedItem("m-b", "lateral_raise", "Lateral raise", lift("lateral_raise", "Lateral raise", "shoulders")),
      preparedItem("i-plank", "side_plank", "Side plank", lift("side_plank", "Side plank", "abdominals")),
      preparedItem("w1", "leg_swing", "Leg swing"),
      preparedItem("w2", "arm_circle", "Arm circle"),
    ],
    {
      prediction: {
        total_s: 58 * MIN,
        by_item: { w1: 3 * MIN, w2: 3 * MIN, "i-squat": 22 * MIN, "g-1": 20 * MIN, "i-plank": 10 * MIN },
        by_section: {},
      },
    },
  );
  if (warmup) {
    const items = ["w1", "w2"].map((id, i) =>
      exerciseItem(id, ["leg_swing", "arm_circle"][i]!, [repsSet(`${id}-1`, 0, { weight_kg: null })]),
    );
    base.session_template.workout.sections!.unshift({ id: "s-warm", name: "Warm-up", items });
  }
  return base;
}

const created = (workout = day({})) =>
  createWorkout({ sessionId: "s", planId: "plan-1", prepared: workout });

async function renderSheet(state: WorkoutState = created(), extra = {}) {
  await rememberUser(fakeMe);
  const exercises = [listedExercise("curl", "Biceps curl", { primary_muscles: ["biceps"] })];
  stubFetch({ "GET /api/v1/workouts/exercises": () => json({ exercises, stacks: [] }) });
  const onDone = vi.fn();
  const onCancel = vi.fn();
  renderScreen(
    <AdjustSheet state={state} units="kg" onDone={onDone} onCancel={onCancel} {...extra} />,
  );
  await screen.findByRole("dialog", { name: "Adjust today" });
  return { onDone, onCancel, user: userEvent.setup() };
}
const toggle = (name: string) => screen.getByRole("switch", { name });
const part = (name: string) => screen.getByRole("button", { name });
const time = () => screen.getByRole("status").textContent;

test("the line says how long it takes now, how long it did, and that the plan stays", async () => {
  const { user } = await renderSheet();
  expect(time()).toBe("About 58 min. Your plan stays the same.");
  await user.click(part("Legs"));
  expect(time()).toBe("About 36 min, was 58. Your plan stays the same.");
});

test("a part's button turns its exercises off and on; single switches turn the button on too", async () => {
  const { user, onDone } = await renderSheet();
  await user.click(part("Shoulders"));
  expect(part("Shoulders")).toHaveAttribute("aria-pressed", "true");
  expect(toggle("Face pull")).not.toBeChecked();
  expect(toggle("Lateral raise")).not.toBeChecked();
  await user.click(toggle("Face pull"));
  expect(part("Shoulders")).toHaveAttribute("aria-pressed", "false");
  await user.click(toggle("Face pull"));
  expect(part("Shoulders")).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "Start workout" }));
  expect(onDone.mock.calls[0]![0].off.sort()).toEqual(["m-a", "m-b"]);
});

test("in a superset only the switched exercise goes off", async () => {
  const { user } = await renderSheet();
  await user.click(toggle("Face pull"));
  expect(toggle("Lateral raise")).toBeChecked();
  const row = toggle("Lateral raise").closest("li")!;
  expect(within(row).getByText("3 sets, superset")).toBeVisible();
  expect(within(toggle("Side plank").closest("li")!).getByText("2 sets each side")).toBeVisible();
});

test("an exercise that is off has no Swap; a finished one has no switch", async () => {
  let state = reduce(created(day({ warmup: false })), { type: "START" }, T0);
  for (const setId of ["a", "b", "c"]) {
    state = reduce(state, { type: "SET_DONE", setId }, T0 + 60_000);
    state = reduce(state, { type: "REST_SKIP" }, T0 + 61_000);
  }
  const { user } = await renderSheet(state, { during: true });
  expect(screen.queryByRole("switch", { name: "Squat" })).toBeNull();
  expect(screen.getByText("3 of 3 sets done")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Legs" })).toBeNull();

  expect(screen.getByRole("button", { name: "Swap Side plank" })).toBeVisible();
  await user.click(toggle("Side plank"));
  expect(screen.queryByRole("button", { name: "Swap Side plank" })).toBeNull();
  expect(screen.getByText("Left out")).toBeVisible();
});

test("the warm-up is one row with its own switch, and no row without a warm-up section", async () => {
  const { user, onDone } = await renderSheet();
  expect(within(toggle("Warm-up").closest("li")!).getByText("2 quick moves")).toBeVisible();
  await user.click(toggle("Warm-up"));
  await user.click(screen.getByRole("button", { name: "Start workout" }));
  expect(onDone.mock.calls[0]![0].off).toEqual(["w1", "w2"]);
});

test("no warm-up section, no such row", async () => {
  await renderSheet(created(day({ warmup: false })));
  expect(screen.queryByRole("switch", { name: "Warm-up" })).toBeNull();
});

test("with everything off Start is disabled", async () => {
  const { user } = await renderSheet();
  for (const name of ["Legs", "Shoulders", "Core"]) await user.click(part(name));
  expect(screen.getByRole("button", { name: "Start workout" })).toBeEnabled(); // the warm-up is left
  await user.click(toggle("Warm-up"));
  expect(screen.getByRole("button", { name: "Start workout" })).toBeDisabled();
});

test("Add puts an exercise at the end; its switch and Swap work as the others'", async () => {
  const { user, onDone } = await renderSheet();
  await user.click(toggle("Side plank"));
  await user.click(screen.getByRole("button", { name: "Add an exercise" }));
  await user.type(await screen.findByRole("searchbox"), "curl");
  await user.click(await screen.findByRole("button", { name: /^Biceps curl/ }));
  await user.click(screen.getByRole("button", { name: "Add" }));

  await screen.findByRole("dialog", { name: "Adjust today" });
  expect(toggle("Side plank")).not.toBeChecked(); // the switches are as they were
  expect(toggle("Biceps curl")).toBeChecked();
  expect(part("Arms")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Start workout" }));
  const { added, off } = onDone.mock.calls[0]![0];
  expect(added).toEqual([
    { itemId: expect.any(String), sets: 3, choice: expect.objectContaining({ eachSide: false }) },
  ]);
  expect(off).toEqual(["i-plank"]);
});

test("Swap shows the new exercise in its row; Cancel after it changes nothing", async () => {
  const { user, onDone, onCancel } = await renderSheet();
  await user.click(screen.getByRole("button", { name: "Swap Squat" }));
  await user.type(await screen.findByRole("searchbox"), "curl");
  await user.click(await screen.findByRole("button", { name: /^Biceps curl/ }));
  await user.click(screen.getByRole("button", { name: "Swap" }));
  await waitFor(() => expect(toggle("Biceps curl")).toBeChecked());
  expect(screen.queryByRole("switch", { name: "Squat" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onDone).not.toHaveBeenCalled();
});

test("Cancel in the swap list goes back to the sheet with its switches as they were", async () => {
  const { user, onCancel } = await renderSheet();
  await user.click(toggle("Side plank"));
  await user.click(screen.getByRole("button", { name: "Swap Squat" }));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  await screen.findByRole("dialog", { name: "Adjust today" });
  expect(toggle("Side plank")).not.toBeChecked();
  expect(onCancel).not.toHaveBeenCalled();
});

test("during the workout: Done, the time left, and what was skipped is off", async () => {
  let state = reduce(created(day({ warmup: false })), { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "a" }, T0 + 60_000);
  state = reduce(state, { type: "REST_SKIP" }, T0 + 61_000);
  state = reduce(state, { type: "SKIP_ITEM", itemId: "i-plank" }, T0 + 62_000);
  const { user, onDone } = await renderSheet(state, { during: true });
  expect(toggle("Side plank")).not.toBeChecked();
  expect(screen.getByText("1 of 3 sets done")).toBeVisible();
  await user.click(toggle("Squat"));
  expect(screen.getByText("1 of 3 sets done, rest left out")).toBeVisible();
  // The superset's 20 min; before, also two thirds of the squat's 22.
  expect(time()).toBe("About 20 min left, was 35. Sets you logged stay.");
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(onDone.mock.calls[0]![0].off.sort()).toEqual(["i-plank", "i-squat"]);
});

test("a start that failed is said, and the sheet stays as it is", async () => {
  await renderSheet(created(), { failed: true });
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start workout" })).toBeEnabled();
});

test("back from the list the focus is where it was: at that exercise's Swap, or at Add", async () => {
  const { user } = await renderSheet();
  await user.click(screen.getByRole("button", { name: "Swap Side plank" }));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Swap Side plank" })).toHaveFocus());

  await user.click(screen.getByRole("button", { name: "Swap Side plank" }));
  await user.type(await screen.findByRole("searchbox"), "curl");
  await user.click(await screen.findByRole("button", { name: /^Biceps curl/ }));
  await user.click(screen.getByRole("button", { name: "Swap" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Swap Biceps curl" })).toHaveFocus());

  await user.click(screen.getByRole("button", { name: "Add an exercise" }));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add an exercise" })).toHaveFocus());
});

test("with everything off no time is said, never 0 minutes", async () => {
  const { user } = await renderSheet(created(day({ warmup: false })));
  for (const name of ["Legs", "Shoulders", "Core"]) await user.click(part(name));
  expect(time()?.trim()).toBe("Your plan stays the same.");
});

test("no Swap when only the other side of the last set is left", async () => {
  const curl = prepared(
    [exerciseItem("i-a", "curl", [repsSet("c1", 60, { side: "each" })])],
    [preparedItem("i-a", "curl", "Curl")],
  );
  let state = reduce(created(curl), { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "a" }, T0 + 60_000);
  await renderSheet(state, { during: true });
  expect(toggle("Curl")).toBeChecked();
  expect(screen.queryByRole("button", { name: "Swap Curl" })).toBeNull();
});

test("the check says the sets the workout then has, also after another swap here", async () => {
  // Right x4, left x3: without sides, then with them again, from the plan's own.
  const sets = [
    ...[1, 2, 3, 4].map((i) => repsSet(`r${i}`, 60, { side: "right" })),
    ...[1, 2, 3].map((i) => repsSet(`l${i}`, 60, { side: "left" })),
  ];
  const raise = prepared([exerciseItem("i-a", "raise", sets)], [preparedItem("i-a", "raise", "Raise")]);
  const { user } = await renderSheet(created(raise));
  const pick = async (from: string) => {
    await user.click(screen.getByRole("button", { name: `Swap ${from}` }));
    await user.type(await screen.findByRole("searchbox"), "curl");
    await user.click(await screen.findByRole("button", { name: /^Biceps curl/ }));
  };
  await pick("Raise");
  expect(screen.getByRole("switch")).toHaveAccessibleDescription("4 sets of 8–10");
  await user.click(screen.getByRole("switch"));
  const said = "4 on the right, 3 on the left";
  expect(screen.getByRole("switch")).toHaveAccessibleDescription(said);
});
