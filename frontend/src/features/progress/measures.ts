// What one point of a lift's history can be measured by, and how each measure is written. Shared
// by the exercise page (ExerciseSummary) and the Strength view (LiftStrength).
import type { TFunction } from "i18next";

import type { ExerciseProgress as Progress } from "../../api/progress";
import { toDisplay, type Units } from "../../lib/units";

export type Point = Progress["points"][number];
export type Measure = "heaviest" | "e1rm" | "volume" | "reps" | "time" | "distance";

export const WEIGHTED: Measure[] = ["heaviest", "e1rm", "volume"];

/** Measured by the point. Heaviest and estimated max are not: the server says them per session. */
type PointMeasure = Exclude<Measure, "heaviest" | "e1rm">;

/** A point's value for a measure, in the unit shown; null when it does not apply. */
export function valueOf(point: Point, measure: PointMeasure, units: Units): number | null {
  switch (measure) {
    case "volume":
      return Number(point.volume_kg) > 0 ? toDisplay(point.volume_kg!, units) : null;
    case "reps":
      return point.best_reps;
    case "time":
      return point.best_time_s;
    case "distance":
      return point.best_distance_m;
  }
}

const logged = (points: Point[], measure: PointMeasure) =>
  points.some((point) => valueOf(point, measure, "kg") !== null);

/** The measures without a weight: reps, time or distance. */
export function plainMeasures(points: Point[], exerciseMeasure: string): Measure[] {
  const preferred: PointMeasure[] =
    exerciseMeasure === "time" || exerciseMeasure === "intervals"
      ? ["time", "reps", "distance"]
      : exerciseMeasure === "distance"
        ? ["distance", "time", "reps"]
        : ["reps", "time", "distance"];
  return preferred.filter((measure) => logged(points, measure));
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
