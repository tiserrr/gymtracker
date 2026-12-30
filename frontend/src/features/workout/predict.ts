// How long an exercise takes, for what the server did not predict: a swap, an added exercise, one
// set more (spec §9.6). The rule is the server's, line by line: `predict_item` and the correction in
// `predict_workout` (backend/src/gymtracker/training/prediction.py).
import type { PlannedSet, Target } from "./workoutMachine";

const WARMUP_REPS = 10;
const WARMUP_REST_S = 60;
/** For a distance with no estimated time. */
const WALKING_PACE_M_PER_S = 3.5;

/** Python's `round`: a half goes to the even number. */
function round(value: number): number {
  const down = Math.floor(value);
  if (value - down !== 0.5) return Math.round(value);
  return down % 2 === 0 ? down : down + 1;
}

/** Seconds one set of this target takes (the top of a range: plan for the long case). */
function workSeconds(target: Target, secondsPerRep: number): number {
  switch (target.kind) {
    case "reps":
      return round(target.max * secondsPerRep);
    case "time":
      return target.max_s;
    case "distance":
      return target.estimated_s ?? round(target.meters / WALKING_PACE_M_PER_S);
    case "intervals":
      return target.rounds * (target.work_s + target.easy_s);
  }
}

/**
 * Seconds for the working sets of one exercise: a set done on both sides counts twice, the rest
 * once and not after the last set; then warm-ups, setup, and the learned pace (null: none) on all
 * but the setup. For a superset: the sets of all members, without a rest of their own.
 */
export function itemSeconds(args: {
  sets: Pick<PlannedSet, "target" | "planSide" | "restS">[];
  warmups: number;
  secondsPerRep: number;
  setupS: number;
  pace: number | null;
}): number {
  const { sets, warmups, secondsPerRep, setupS, pace } = args;
  const work = sets.reduce(
    (sum, set) =>
      sum + workSeconds(set.target, secondsPerRep) * (set.planSide === "each" ? 2 : 1),
    0,
  );
  const rest = sets.slice(0, -1).reduce((sum, set) => sum + set.restS, 0);
  const stretch =
    work + rest + warmups * (round(WARMUP_REPS * secondsPerRep) + WARMUP_REST_S);
  return stretch + setupS + round(stretch * ((pace ?? 1) - 1));
}
