// Swapping for any exercise and adding one (pictures swap-search-phone, swap-search-results-phone,
// swap-check-phone): what is listed before and after typing, the check, and what is handed on.
// Invented data.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ListedExercise } from "./exerciseList";
import { cachePrepared, rememberUser } from "../../offline/db";
import { ask } from "../../offline/asks";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import {
  exerciseItem,
  exerciseSummary,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  substitute,
} from "../../test/workoutFixtures";
import { ExercisePicker, type PickFor } from "./ExercisePicker";
import type { SwapChoice } from "./exerciseSwap";
import { createWorkout, type PlannedSet, setsAfterSwap, type WorkoutState } from "./workoutMachine";

const LIST = "GET /api/v1/workouts/exercises";
const PLAN = "plan-1";
const TARGET = { kind: "reps" as const, min: 12, max: 12 };

const workout = prepared(
  [exerciseItem("i-raise", "lateral_raise", [1, 2, 3].map((i) => repsSet(`p${i}`, 60, { target: TARGET })))],
  [
    preparedItem("i-raise", "lateral_raise", "Lateral raise", {
      substitutes: [
        substitute("cable_raise", "Cable lateral raise", "Steady pull all the way up"),
        { ...substitute("machine_raise", "One-arm machine lateral raise"), is_unilateral: true },
      ],
    }),
  ],
);
/** Another workout of the plan: shoulder press, and the lateral raise again. */
const otherDay = prepared(
  [
    exerciseItem("i-press", "shoulder_press", [repsSet("q1", 60)]),
    exerciseItem("i-raise-2", "lateral_raise", [repsSet("q2", 60)]),
  ],
  [
    preparedItem("i-press", "shoulder_press", "Shoulder press", {
      exercise: { ...exerciseSummary("shoulder_press", "Shoulder press"), primary_muscles: ["shoulders"] },
    }),
    preparedItem("i-raise-2", "lateral_raise", "Lateral raise"),
  ],
);

const last = (kg: string, reps: number, side: "right" | null = null) => ({
  last: {
    date: "2026-12-07",
    sets: [{ set_index: 0, kg, reps, side, duration_s: null, distance_m: null, pain: null }],
  },
  marks: { start_kg: kg, left_kg: null, right_kg: null, reps, seconds: null, meters: null, sessions: 1 },
  held: null,
});
const LISTED: ListedExercise[] = [
  listedExercise("lateral_raise", "Lateral raise", { primary_muscles: ["shoulders"] }),
  listedExercise("cable_raise", "Cable lateral raise", { primary_muscles: ["shoulders"] }),
  listedExercise("machine_raise", "One-arm machine lateral raise", { is_unilateral: true }),
  listedExercise("dumbbell_row", "Dumbbell row", { primary_muscles: ["middle back"], is_unilateral: true }),
  listedExercise("cable_row", "Cable row", { primary_muscles: ["middle back"], done: last("40.000", 10) as never }),
  listedExercise("squat", "Squat", { primary_muscles: ["quadriceps"] }),
  listedExercise("custom-1", "My sled row", { primary_muscles: ["lats"], is_custom: true }),
  listedExercise("plank", "Plank", { primary_muscles: ["abdominals"], measure: "time" }),
];

/** What the workout's own rules make of a swap. */
const setsWith = (state: WorkoutState = created()) =>
  (choice: SwapChoice): PlannedSet[] => setsAfterSwap(state, "i-raise", choice);
const created = () => createWorkout({ sessionId: "s", planId: PLAN, prepared: workout });

const swapping = (extra: Partial<Extract<PickFor, { kind: "swap" }>> = {}): PickFor => ({
  kind: "swap",
  insteadOf: { slug: "lateral_raise", name: "Lateral raise", plannedSlug: "lateral_raise" },
  setsWith: setsWith(),
  startSide: "right",
  ...extra,
});

async function renderPicker(
  mode: PickFor = swapping(),
  { list = LISTED as ListedExercise[] | null, units = "kg" as const as "kg" | "lb" } = {},
) {
  await rememberUser(fakeMe);
  for (const [id, one] of [["w-a", workout], ["w-b", otherDay]] as const) {
    await cachePrepared(PLAN, id, one, await ask(), []);
  }
  stubFetch({
    [LIST]: () => {
      if (!list) throw new TypeError("Failed to fetch");
      return json({ exercises: list, stacks: [] });
    },
  });
  const onPick = vi.fn();
  const onCancel = vi.fn();
  renderScreen(
    <ExercisePicker
      mode={mode}
      suggested={mode.kind === "swap" ? workout.items[0]!.substitutes : []}
      prepared={workout}
      planId={PLAN}
      exclude={["lateral_raise"]}
      units={units}
      onPick={onPick}
      onCancel={onCancel}
    />,
  );
  await screen.findByRole("region", { name: "In your plan" });
  return { onPick, onCancel, user: userEvent.setup() };
}

const listNamed = (name: string) =>
  within(screen.getByRole("region", { name }))
    .getAllByRole("button")
    .map((row) => row.querySelector(".row__title")!.textContent);
const search = () => screen.getByRole("searchbox", { name: "Search all exercises" });

test("before typing: Suggested with reasons, then In your plan without today's exercises", async () => {
  await renderPicker();
  expect(screen.getByRole("dialog", { name: "Swap" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Instead of Lateral raise" })).toBeVisible();
  expect(listNamed("Suggested")).toEqual(["Cable lateral raise", "One-arm machine lateral raise"]);
  expect(screen.getByRole("button", { name: /^Cable.*Steady pull all the way up/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /^One-arm.*One side at a time/ })).toBeVisible();
  expect(listNamed("In your plan")).toEqual(["Shoulder press"]);
  expect(screen.getByRole("button", { name: /^Shoulder press.*Shoulders/ })).toBeVisible();
});

test("typing searches every exercise, own ones too; choosing a muscle does as well", async () => {
  const { user } = await renderPicker();
  await user.type(search(), "row");
  await waitFor(() => expect(listNamed("Exercises")).toEqual(["Cable row", "Dumbbell row", "My sled row"]));
  expect(screen.getByRole("button", { name: /^Cable row.*Both arms together/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /^Dumbbell row.*One side at a time/ })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Suggested" })).toBeNull();

  await user.clear(search());
  await user.click(screen.getByRole("button", { name: /muscle/i }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Quadriceps" })); // comes with the list
  await waitFor(() => expect(listNamed("Exercises")).toEqual(["Squat"]));
  // Not done with the arms: its muscle says more.
  expect(screen.getByRole("button", { name: /^Squat.*Quadriceps/ })).toBeVisible();
});

test("no match says so; the exercise being swapped is never in the list", async () => {
  const { user } = await renderPicker();
  await user.type(search(), "raise");
  await waitFor(() =>
    expect(listNamed("Exercises")).toEqual(["Cable lateral raise", "One-arm machine lateral raise"]),
  );
  await user.type(search(), "xyz");
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("No exercise matches"));
});

test("picking opens the check; Back returns to the list with the words still there", async () => {
  const { user, onCancel } = await renderPicker();
  await user.type(search(), "row");
  await user.click(await screen.findByRole("button", { name: /^Dumbbell row/ }));
  expect(screen.getByRole("heading", { name: "Dumbbell row" })).toHaveFocus();
  expect(screen.getByText("Instead of Lateral raise")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(search()).toHaveValue("row");
  await waitFor(() => expect(screen.getByRole("button", { name: /^Dumbbell row/ })).toHaveFocus());
  expect(onCancel).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test("the check starts Each side as last done, else as the library says, with last time's weight", async () => {
  const lastRight = { done: last("22.500", 10, "right") as never };
  const list = [...LISTED, listedExercise("curl", "Curl", lastRight)];
  const { user } = await renderPicker(swapping(), { list });
  const open = async (name: string) => {
    await user.clear(search());
    await user.type(search(), name);
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
  };
  await open("Dumbbell row"); // never done: the library says one side
  expect(screen.getByRole("switch", { name: "Each side" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: /Weight/ })).toHaveValue("");
  expect(screen.getByPlaceholderText("First time, you choose")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back" }));

  await open("Curl"); // last done one side at a time, whatever the library says
  expect(screen.getByRole("switch", { name: "Each side" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: /Weight/ })).toHaveValue("22.5");
  await user.click(screen.getByRole("button", { name: "Back" }));

  await open("Plank"); // in seconds: no weight
  expect(screen.queryByRole("textbox", { name: /Weight/ })).toBeNull();
  expect(screen.getByRole("switch")).toHaveAccessibleDescription("3 sets of 30–45 s");
});

test("Each side says '3 sets of 12 right, then 12 left'; off, '3 sets of 12'", async () => {
  const { user } = await renderPicker();
  await user.click(screen.getByRole("button", { name: /^One-arm machine/ }));
  const each = screen.getByRole("switch", { name: "Each side" });
  expect(each).toHaveAccessibleDescription("3 sets of 12 right, then 12 left");
  await user.click(each);
  expect(each).toHaveAccessibleDescription("3 sets of 12");
});

test("Each side starts with the plan's side, and one set is one set", async () => {
  const one = (choice: SwapChoice) => setsWith()(choice).slice(0, 1);
  const { user } = await renderPicker(swapping({ startSide: "left", setsWith: one }));
  await user.click(screen.getByRole("button", { name: /^One-arm machine/ }));
  expect(screen.getByRole("switch")).toHaveAccessibleDescription("1 set of 12 left, then 12 right");
});

test("Swap sends the exercise, Each side, and the weight only if it was changed", async () => {
  const { user, onPick } = await renderPicker();
  await user.type(search(), "cable row");
  await user.click(await screen.findByRole("button", { name: /^Cable row/ }));
  await user.click(screen.getByRole("button", { name: "Swap" }));
  const cable = LISTED.find((e) => e.slug === "cable_row");
  expect(onPick).toHaveBeenCalledWith({ exercise: cable, eachSide: false }, 3);
});

test("a typed weight is in the user's unit and handed on in kilograms", async () => {
  const { user, onPick } = await renderPicker(swapping(), { units: "lb" });
  await user.click(screen.getByRole("button", { name: /^One-arm machine/ }));
  const weight = screen.getByRole("textbox", { name: /Weight/ });
  await user.type(weight, "2x2,5");
  expect(weight).toHaveValue("22,5"); // no letters
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(onPick.mock.calls[0]![0]).toMatchObject({ eachSide: true, kg: "10.206" });
});

test("back to the plan's own exercise: nothing to choose, the plan says how", async () => {
  const insteadOf = { slug: "cable_raise", name: "Cable lateral raise", plannedSlug: "lateral_raise" };
  const { user, onPick } = await renderPicker(swapping({ insteadOf }));
  await user.type(search(), "lateral raise");
  await user.click(await screen.findByRole("button", { name: /^Lateral raise/ }));
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("Back to your plan, with its sets and weights.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(onPick).toHaveBeenCalledTimes(1);
});

test("Add has the title 'Add', the number of sets from 1 to 10 (starts at 3) and the button 'Add'", async () => {
  const { user, onPick } = await renderPicker({ kind: "add" });
  expect(screen.getByRole("dialog", { name: "Add" })).toBeVisible();
  expect(screen.queryByText(/Instead of/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Suggested" })).toBeNull();
  await user.type(search(), "dumbbell row");
  await user.click(await screen.findByRole("button", { name: /^Dumbbell row/ }));
  expect(screen.getByRole("switch")).toHaveAccessibleDescription("3 sets of 8–12 right, then 8–12 left");

  const sets = screen.getByRole("textbox", { name: "Sets" });
  expect(sets).toHaveValue("3");
  await user.clear(sets);
  await user.type(sets, "99{Enter}");
  expect(sets).toHaveValue("10");
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ eachSide: true }), 10);
});

test("without the list: suggested and plan exercises are there, and search says it needs signal once", async () => {
  const { user } = await renderPicker(swapping(), { list: null });
  expect(listNamed("Suggested")).toHaveLength(2);
  expect(listNamed("In your plan")).toEqual(["Shoulder press"]);
  await user.type(search(), "shoulder");
  await waitFor(() => expect(listNamed("Exercises")).toEqual(["Shoulder press"]));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent(
      "Searching all exercises works once this phone has been online.",
    ),
  );
});

test("two taps on Swap swap once", async () => {
  const { user, onPick } = await renderPicker();
  await user.click(screen.getByRole("button", { name: /^Cable lateral raise/ }));
  await user.dblClick(screen.getByRole("button", { name: "Swap" }));
  expect(onPick).toHaveBeenCalledTimes(1);
});

test("Back finds the row again on a phone that gives a tapped button no focus", async () => {
  const { user } = await renderPicker();
  await user.click(search());
  fireEvent.click(screen.getByRole("button", { name: /^One-arm machine/ })); // as Safari taps
  await user.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^One-arm machine/ })).toHaveFocus());
});

test("last time's weight cleared comes back on leaving the field: it is what the set starts with", async () => {
  const { user, onPick } = await renderPicker();
  await user.type(search(), "cable row");
  await user.click(await screen.findByRole("button", { name: /^Cable row/ }));
  const weight = screen.getByRole("textbox", { name: /Weight/ });
  await user.clear(weight);
  await user.tab();
  expect(weight).toHaveValue("40");
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(onPick.mock.calls[0]![0].kg).toBeUndefined();
});

test("the filter says which muscle is chosen", async () => {
  const { user } = await renderPicker();
  await user.click(screen.getByRole("button", { name: "Filter by muscle" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Quadriceps" })); // comes with the list
  expect(screen.getByRole("button", { name: "Filter by muscle: Quadriceps" })).toBeVisible();
});
