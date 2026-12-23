// What one point of a lift's history can be measured by, and how each measure is written. Shared
// by the exercise page (ExerciseProgress) and the Strength view (LiftStrength).
import type { TFunction } from "i18next";

import type { ExerciseProgress as Progress } from "../../api/progress";
import { toDisplay, type Units } from "../../lib/units";

export type Point = Progress["points"][number];
export type Measure = "heaviest" | "e1rm" | "volume" | "reps" | "time" | "distance";

export const WEIGHTED: Measure[] = ["heaviest", "e1rm", "volume"];

/** A point's value for a measure, in the unit shown; null when it does not apply. */
export function valueOf(point: Point, measure: Measure, units: Units): number | null {
  const kg = (value: string | null) => (value !== null && Number(value) > 0 ? toDisplay(value, units) : null);
  switch (measure) {
    case "heaviest":
      return kg(point.heaviest_kg);
    case "e1rm":
      return kg(point.e1rm_kg);
    case "volume":
      return kg(point.volume_kg);
    case "reps":
      return point.best_reps;
    case "time":
      return point.best_time_s;
    case "distance":
      return point.best_distance_m;
  }
}

/**
 * The measures worth a switch: heaviest, estimated max and total when any set had weight;
 * otherwise reps, time or distance, whichever was logged (the exercise's own measure first).
 */
export function measuresFor(points: Point[], exerciseMeasure: string): Measure[] {
  return logged(points, "heaviest") ? WEIGHTED : plainMeasures(points, exerciseMeasure);
}

const logged = (points: Point[], measure: Measure) =>
  points.some((point) => valueOf(point, measure, "kg") !== null);

/** The measures without a weight: reps, time or distance. */
export function plainMeasures(points: Point[], exerciseMeasure: string): Measure[] {
  const preferred: Measure[] =
    exerciseMeasure === "time" || exerciseMeasure === "intervals"
      ? ["time", "reps", "distance"]
      : exerciseMeasure === "distance"
        ? ["distance", "time", "reps"]
        : ["reps", "time", "distance"];
  return preferred.filter((measure) => logged(points, measure));
}

export function unitOf(t: TFunction, measure: Measure, units: Units): string {
  if (WEIGHTED.includes(measure)) return units;
  if (measure === "reps") return t("progress.unit_reps");
  return measure === "time" ? t("progress.unit_seconds") : t("progress.unit_metres");
}

export function formatterFor(t: TFunction, measure: Measure, units: Units, locale: string) {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  return (value: number): string => {
    if (WEIGHTED.includes(measure)) return `${number.format(value)} ${units}`;
    if (measure === "reps") return t("figures.reps", { count: value });
    const n = number.format(value);
    return measure === "time" ? t("figures.seconds", { n }) : t("figures.metres", { n });
  };
}
