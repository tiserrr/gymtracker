import i18n from "../../i18n";
import { type ChangeLine, type ChangeWords, lineInSentence, lineUnderName } from "./changeWords";

const NAMES: Record<string, [name: string, own?: boolean]> = {
  squat: ["Barbell Squat"],
  press: ["Leg Press"],
  rdl: ["Romanian Deadlift"],
  push: ["Triceps Pushdown"],
  row: ["Dumbbell Row"],
  mine: ["garage Rope Thing", true],
};
const words: ChangeWords = {
  t: i18n.t,
  exercise: (slug) => ({ name: NAMES[slug]![0], own: NAMES[slug]![1] ?? false }),
  units: "kg",
  locale: "en",
};
const line = (key: ChangeLine["key"], exercises: string[], values: ChangeLine["values"] = {}): ChangeLine => ({
  key,
  workout: "Day C",
  exercises,
  values,
});

test.each<[ChangeLine, under: string, said: string]>([
  [line("exercise_swapped", ["press", "squat"]), "Instead of leg press", "Barbell squat instead of leg press"],
  [line("exercise_swapped", ["mine", "rdl"]), "Instead of garage Rope Thing", "Romanian deadlift instead of garage Rope Thing"],
  [line("exercise_swapped", ["rdl", "mine"]), "Instead of Romanian deadlift", "garage Rope Thing instead of Romanian deadlift"],
  [line("rest", ["squat"], { from: 120, to: 90 }), "Rest 1:30, was 2:00", "Barbell squat rest 1:30, was 2:00"],
  [line("sets", ["squat"], { from: 2, to: 1 }), "1 set, was 2", "Barbell squat 1 set, was 2"],
  [line("sets", ["squat"], { from: 1, to: 3 }), "3 sets, was 1", "Barbell squat 3 sets, was 1"],
  [line("reps", ["squat"], { from: "8", to: "6–8" }), "6–8 reps, was 8", "Barbell squat 6–8 reps, was 8"],
  [line("target", ["squat"], { from: "8 reps", to: "40 s" }), "40 s, was 8 reps", "Barbell squat 40 s, was 8 reps"],
  [line("weight", ["squat"], { from: "72.5", to: "75" }), "Weight 75 kg, was 72.5", "Barbell squat weight 75 kg, was 72.5"],
  [line("weight", ["squat"], { from: null, to: "75" }), "Weight 75 kg, had none before", "Barbell squat weight 75 kg, had none before"],
  [line("weight", ["squat"], { from: "72.5", to: null }), "No planned weight, was 72.5 kg", "Barbell squat no planned weight, was 72.5 kg"],
  [
    line("weight", ["squat"], { from: ["60", null], to: ["62.5", "65"], sets: [2, 3] }),
    "Weight 62.5, 65 kg, was 60, none (sets 2, 3)",
    "Barbell squat weight 62.5, 65 kg, was 60, none (sets 2, 3)",
  ],
  [line("sets_added", ["squat"], { target: "8 reps", weight: "60", sets: [4] }), "Set 4 added, 8 reps, 60 kg", "Barbell squat set 4 added, 8 reps, 60 kg"],
  [line("sets_added", ["squat"], { target: "40 s", weight: null, sets: [4] }), "Set 4 added, 40 s", "Barbell squat set 4 added, 40 s"],
  [line("group_made", ["push", "row"], { kind: "superset" }), "Now a superset with dumbbell row", "Triceps pushdown and dumbbell row are now a superset"],
  [line("group_split", ["push", "row"], { kind: "circuit" }), "No longer a circuit", "Triceps pushdown and dumbbell row are no longer a circuit"],
  [line("rounds", ["push", "row"], { from: 3, to: 1 }), "1 round, was 3", "Triceps pushdown and dumbbell row 1 round, was 3"],
  [line("reps", ["squat"], { from: "3", to: "1" }), "1 rep, was 3", "Barbell squat 1 rep, was 3"],
  [line("weight_kept", ["squat"], { weight: "130" }), "Still has the weight planned before, 130 kg", "Barbell squat still has the weight planned before, 130 kg"],
  [line("exercise_moved_here", ["squat"], { from: "Day A" }), "Moved here from Day A", "Barbell squat moved here from Day A"],
  [line("group_added", ["push", "row"], { kind: "superset" }), "Added as a superset", "Triceps pushdown and dumbbell row added as a superset"],
  [line("group_kind", ["push", "row"], { kind: "circuit" }), "Now a circuit", "Triceps pushdown and dumbbell row are now a circuit"],
  [line("workout_renamed", [], { from: "Day X" }), "Renamed from Day X", "Renamed from Day X"],
  [line("workout_day", [], { from: 0, to: null }), "Moved from Monday to no fixed day", "Moved from Monday to no fixed day"],
  [line("more", [], { count: 3 }), "And 3 more changes", "And 3 more changes"],
])("%j", (given, under, said) => {
  expect(lineUnderName(given, words)).toBe(under);
  expect(lineInSentence(given, words)).toBe(said);
});

test("weights are in the person's unit", () => {
  const given = line("weight", ["squat"], { from: "20", to: "22.5" });
  expect(lineUnderName(given, { ...words, units: "lb" })).toMatch(/^Weight 49(\.\d+)? lb, was 44(\.\d+)?$/);
});
