// The weight a plan's row shows and the line about the next plate, from the prepared workouts.
import { expect, test } from "vitest";

import i18n from "../../i18n";
import { exerciseItem, preparedItem, repsSet } from "../../test/workoutFixtures";
import { itemWords, memberWords, plateWords, stepKgOf, substitutesOf, weightOf } from "./figures";
import type { GroupItem } from "./ops";

const t = i18n.t.bind(i18n);
const marks = (kg: string) => ({
  left_kg: kg, right_kg: kg, start_kg: "60.000", reps: null, seconds: null, meters: null, sessions: 4,
});
const lift = (reason = "increase", kg = "75.000") =>
  preparedItem("i-1", "romanian_deadlift", "Romanian deadlift", {
    suggestion: {
      reason: reason as never,
      sets: [{ kg: "70.000", reps: 8 }, { kg, reps: 8 }],
    },
    marks: marks("75.000"),
  });
const item = exerciseItem("i-1", "romanian_deadlift", [
  repsSet("p1", 120, { target: { kind: "reps", min: 6, max: 8 }, weight_kg: "65.000" }),
  repsSet("p2", 120, { target: { kind: "reps", min: 6, max: 8 }, weight_kg: "65.000" }),
]);
const words = (prepared: ReturnType<typeof lift> | undefined, units: "kg" | "lb" = "kg") =>
  itemWords(t, item, new Map(prepared ? [["i-1", prepared]] : []), units, "en");

test("a row has the best suggested weight, in the user's units", () => {
  expect(words(lift())).toBe("2 × 6–8, 75 kg");
  expect(words(lift(), "lb")).toBe("2 × 6–8, 165.3 lb");
});

test("without figures it has the planned weight, and without that none", () => {
  expect(words(undefined)).toBe("2 × 6–8, 65 kg");
  const none = exerciseItem("i-1", "x", item.sets.map((s) => ({ ...s, weight_kg: null })));
  expect(itemWords(t, none, new Map(), "kg", "en")).toBe("2 × 6–8");
});

test("a lift never done shows the plan as it is now, not the answer from before the change", () => {
  expect(words(lift("no_history", "40.000"))).toBe("2 × 6–8, 65 kg");
});

test("figures for the exercise that was here before a swap do not count", () => {
  const other = { ...item, exercise: "leg_press" };
  const figures = new Map([["i-1", lift()]]);
  expect(weightOf(other.exercise, "i-1", "65.000", figures)).toBe("65.000");
  expect(plateWords(t, figures.get("i-1"), "leg_press", "kg", "en")).toBeNull();
});

test("a superset member shows its rounds, target and weight", () => {
  const group = { rounds: 3 } as GroupItem;
  const member = {
    id: "m-1", exercise: "face_pull", target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg: "20.000", side: null, cues: "",
  };
  expect(memberWords(t, group, member, new Map(), "kg", "en")).toBe("3 × 12–15, 20 kg");
});

test("the next plate, but not for a lift that is held or has no weight", () => {
  const say = (prepared: ReturnType<typeof lift>) =>
    plateWords(t, prepared, "romanian_deadlift", "kg", "en");
  expect(say(lift())).toBe("You're at 75 kg. Next plate 80 kg");
  expect(say(lift("hold_pain"))).toBeNull();
  expect(say(lift("deload"))).toBeNull();
  expect(say({ ...lift(), marks: null })).toBeNull();
  expect(plateWords(t, undefined, "romanian_deadlift", "kg", "en")).toBeNull();
});

test("the step is the lift's own, else the user's for its equipment", () => {
  const increments = { barbell: 2.5, dumbbell: 2, machine: 5, cable: 2.5, kettlebell: 4, other: 2.5 };
  expect(stepKgOf(lift(), "romanian_deadlift", "machine", increments)).toBe(2.5);
  expect(stepKgOf(undefined, "romanian_deadlift", "machine", increments)).toBe(5);
  expect(stepKgOf(undefined, "romanian_deadlift", undefined, undefined)).toBe(2.5);
  // Just swapped: the figures are still the old lift's.
  expect(stepKgOf(lift(), "leg_press", "machine", increments)).toBe(5);
});

test("substitutes come with the figures, else from the library entry", () => {
  const known = { ...lift(), substitutes: [{ slug: "leg_curl" }] } as never;
  expect(substitutesOf(known, "romanian_deadlift", undefined, () => undefined).map((s) => s.slug)).toEqual(["leg_curl"]);
  const library = { substitutions: [{ slug: "hip_thrust", name: "Hip thrust", reason: "Kinder" }] };
  expect(substitutesOf(undefined, "leg_press", library as never, () => undefined)).toEqual([
    { slug: "hip_thrust", name: "Hip thrust", reason: "Kinder", images: [], is_unilateral: false },
  ]);
  // Just swapped: the old lift's substitutes are not this one's.
  expect(substitutesOf(known, "leg_press", library as never, () => undefined)[0]!.slug).toBe("hip_thrust");
});
