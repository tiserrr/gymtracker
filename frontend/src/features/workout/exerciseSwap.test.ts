import { listedExercise } from "../../test/workoutFixtures";
import { convertSides, firstEachSide, firstValues, targetFor } from "./exerciseSwap";
import type { LastSet, PlanSide } from "./workoutMachine";

const REPS = { kind: "reps" as const, min: 8, max: 12 };

const last = (...sets: Partial<LastSet>[]) => ({
  date: "2026-12-07",
  sets: sets.map((set, set_index) => ({
    set_index,
    kg: null,
    reps: null,
    side: null,
    duration_s: null,
    distance_m: null,
    pain: null,
    ...set,
  })),
});
const done = (...sets: Partial<LastSet>[]) =>
  listedExercise("dumbbell_row", "Dumbbell row", {
    done: { last: last(...sets), marks: null as never, held: null },
  });

test.each<[PlanSide[], boolean, PlanSide[]]>([
  [[null, null, null], true, ["each", "each", "each"]],
  [["each", "each", "each", "right"], false, [null, null, null, null]],
  [["right", "right", "right", "right", "left", "left", "left"], false, [null, null, null, null]],
  [["left", "left", "right"], false, [null, null]],
  [["each", "each", "each", "right"], true, ["each", "each", "each", "right"]],
  [[null, null], false, [null, null]],
])("convertSides %j, each side %s", (from, eachSide, to) => {
  const sides = convertSides(
    from.map((side, id) => ({ id, side })),
    (s) => s.side,
    (s, side) => ({ ...s, side }),
    eachSide,
  );
  expect(sides.map((s) => s.side)).toEqual(to);
  expect(new Set(sides.map((s) => s.id)).size).toBe(to.length);
});

test("figures come from last time, the last set repeated when there are more sets now", () => {
  const row = done({ kg: "24.000", reps: 10 }, { kg: "22.000", reps: 9 });
  const figures = [0, 1, 2].map((i) => firstValues(row, REPS, i));
  expect(figures.map((v) => [v.kg, v.reps])).toEqual([
    ["24.000", 10],
    ["22.000", 9],
    ["22.000", 9],
  ]);
});

test("last time it came in for the third set only: its sets still count from the first", () => {
  const row = done({ set_index: 2, kg: "24.000", reps: 10 }, { set_index: 3, kg: "22.000", reps: 9 });
  expect([0, 1].map((i) => firstValues(row, REPS, i).kg)).toEqual(["24.000", "22.000"]);
});

test("never done: empty weight, and the plan's lowest reps", () => {
  const row = listedExercise("dumbbell_row", "Dumbbell row");
  const wanted = { kg: null, reps: 8, duration_s: null, distance_m: null };
  expect(firstValues(row, REPS, 0)).toEqual(wanted);
  expect(firstValues(undefined, REPS, 0)).toEqual(wanted);
});

test("a weight typed in the check goes to every set; the reps still come from last time", () => {
  const row = done({ kg: "24.000", reps: 10 }, { kg: "22.000", reps: 9 });
  const figures = [0, 1, 2].map((i) => firstValues(row, REPS, i, "20.000"));
  expect(figures.map((v) => [v.kg, v.reps])).toEqual([
    ["20.000", 10],
    ["20.000", 9],
    ["20.000", 9],
  ]);
});

test("reps to time: last time's seconds, else 30 with the target 30 to 45", () => {
  const target = targetFor("time", REPS);
  expect(target).toEqual({ kind: "time", min_s: 30, max_s: 45 });
  expect(firstValues(undefined, target, 0)).toMatchObject({ kg: null, reps: null, duration_s: 30 });
  expect(firstValues(done({ duration_s: 40 }), target, 1)).toMatchObject({ duration_s: 40 });
  // Of the same kind: the set's own target stays.
  expect(targetFor("reps", REPS)).toBe(REPS);
});

test("each side starts as last done, else as the library says", () => {
  expect(firstEachSide(listedExercise("a", "A", { is_unilateral: true }))).toBe(true);
  expect(firstEachSide(listedExercise("a", "A"))).toBe(false);
  expect(firstEachSide(done({ side: "right" }))).toBe(true);
  expect(firstEachSide({ ...done({ side: null }), is_unilateral: true })).toBe(false);
});
