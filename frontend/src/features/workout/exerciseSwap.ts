// What a set becomes when another exercise takes its place, or an exercise is added (adjust-today
// design §7, §8): its sides, its target and the figures it starts from. Pure functions; which sets
// change, and when, is the reducer's part (workoutMachine.ts).
import { TARGET_DEFAULTS } from "../plan/ops";
import type { ListedExercise } from "./exerciseList";
import type { LastSet, PlanSide, SetValues, Side, Target } from "./workoutMachine";

/** What the check says: the exercise to do, how, and how heavy. */
export interface SwapChoice {
  exercise: ListedExercise;
  eachSide: boolean;
  /** Typed in the check; undefined: left as it was offered. */
  kg?: string;
}

const KIND: Record<string, Target["kind"]> = {
  time: "time",
  distance: "distance",
  intervals: "intervals",
};

/** The kind of target an exercise measured this way has. */
export const targetKind = (measure: string): Target["kind"] => KIND[measure] ?? "reps";

/**
 * These sets for an exercise done one side at a time, or not. One-sided sets that stay one-sided
 * keep their sides. Sets that lose their sides are as many as the side with more of them had
 * (right 4, left 3: four), so what only the other side had goes.
 */
export function convertSides<T>(
  sets: T[],
  sideOf: (set: T) => PlanSide,
  withSide: (set: T, side: PlanSide) => T,
  eachSide: boolean,
): T[] {
  if (eachSide) return sets.map((set) => (sideOf(set) === null ? withSide(set, "each") : set));
  const count = (side: Side) => sets.filter((set) => sideOf(set) === side).length;
  const fewer: Side = count("right") < count("left") ? "right" : "left";
  return sets
    .filter((set) => sideOf(set) !== fewer)
    .map((set) => (sideOf(set) === null ? set : withSide(set, null)));
}

/** The set's own target if the exercise is measured that way, else what the plan editor gives. */
export function targetFor(measure: string, target: Target): Target {
  const kind = targetKind(measure);
  return target.kind === kind ? target : TARGET_DEFAULTS[kind];
}

/** Whether the check starts with "Each side" on: as last done, else as the library says. */
export function firstEachSide(exercise: ListedExercise): boolean {
  const last = exercise.done?.last?.sets ?? [];
  return last.length > 0 ? last.some((set) => set.side !== null) : exercise.is_unilateral;
}

/**
 * Last time's set at this place (and on this side, if there is one). The places are counted, not
 * read: last time the exercise may itself have come in for the third set.
 */
export function lastAt(last: LastSet[], place: number, side: Side | null): LastSet | undefined {
  const index = [...new Set(last.map((set) => set.set_index))].sort((a, b) => a - b)[place];
  const same = last.filter((set) => set.set_index === index);
  return same.find((set) => set.side === side) ?? same[0];
}

/**
 * The figures a set of this exercise starts from: last time's at the same place, its last set
 * repeated when there are more now; never done, no weight and the target's lowest. `kg` is the
 * weight typed in the check.
 */
export function firstValues(
  exercise: ListedExercise | undefined,
  target: Target,
  index: number,
  kg?: string,
): SetValues {
  const sets = exercise?.done?.last?.sets ?? [];
  const places = new Set(sets.map((set) => set.set_index)).size;
  const last = lastAt(sets, Math.min(index, places - 1), null);
  return {
    kg: kg ?? last?.kg ?? null,
    reps: target.kind === "reps" ? (last?.reps ?? target.min) : null,
    duration_s:
      target.kind === "time"
        ? (last?.duration_s ?? target.min_s)
        : target.kind === "intervals"
          ? target.rounds * (target.work_s + target.easy_s)
          : null,
    distance_m: target.kind === "distance" ? (last?.distance_m ?? target.meters) : null,
  };
}
