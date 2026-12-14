// The warm-up weights the plan editor previews, by the server's rule (backend
// training/warmup.py and training/rounding.py), so the preview matches the workout:
// - each step is a percentage of the working weight, rounded to the user's step for the
//   exercise's equipment (exactly halfway goes up);
// - never as heavy as the first working set: then one step below it, and dropped if that
//   leaves nothing to lift.
// Weights are kg decimal strings. The arithmetic is done in grams (integers), so no float drift.

export interface Increments {
  barbell: number;
  dumbbell: number;
  machine: number;
  cable: number;
  kettlebell: number;
  other: number;
}

const grams = (kg: string | number) => Math.round(Number(kg) * 1000);
const kgString = (g: number) => (g / 1000).toFixed(3);

/** The user's weight step for an equipment name from the library (server: increment_for). */
export function incrementFor(equipment: string, increments: Increments): string {
  const name = equipment.trim().toLowerCase();
  let step = increments.other;
  if (name === "barbell" || name === "e-z curl bar") step = increments.barbell;
  else if (name === "dumbbell") step = increments.dumbbell;
  else if (name === "machine") step = increments.machine;
  else if (name === "cable") step = increments.cable;
  else if (name === "kettlebell" || name === "kettlebells") step = increments.kettlebell;
  return kgString(grams(step));
}

/** The warm-up sets for a first working weight (none without a weight to scale). */
export function warmupWeights(
  steps: { percent: number; reps: number }[],
  firstWorkingKg: string | null,
  stepKg: string,
): { kg: string; reps: number }[] {
  if (firstWorkingKg === null || grams(firstWorkingKg) <= 0) return [];
  const working = grams(firstWorkingKg);
  const step = grams(stepKg);
  return steps.flatMap(({ percent, reps }) => {
    // working × percent / 100, rounded half up to a multiple of the step. The quotient of two
    // integers is exact when it is a half, so Math.floor(q + 0.5) rounds halves up correctly.
    let g = step > 0 ? Math.floor((working * percent) / (100 * step) + 0.5) * step : (working * percent) / 100;
    if (g >= working) g = working - step;
    return g > 0 ? [{ kg: kgString(g), reps }] : [];
  });
}
