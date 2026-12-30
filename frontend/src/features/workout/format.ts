// Figures as words for the workout screens: "52.5 kg × 8", "3 × 8–10", "Then 52.5 kg × 8".
// Every function takes `t`, so all text stays in the i18n catalogue.
import type { TFunction } from "i18next";

import { lifted } from "../../lib/plates";
import { roundedMinutes } from "../../lib/time";
import { toDisplay, type Units } from "../../lib/units";
import type { SetValues, StepView, Target } from "./workoutMachine";

export function formatWeight(kg: string, units: Units, locale = "en"): string {
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(
    toDisplay(kg, units),
  );
  return `${amount} ${units}`;
}

/** "80 kg", "185 lb": a plate's weight, already in the user's unit. */
export function formatPlateWeight(value: number, units: Units, locale: string): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)} ${units}`;
}

/** A set as done (or done last time): "52.5 kg × 8", "8 reps", "40 s", "250 m". */
export function formatSet(
  t: TFunction,
  values: Partial<SetValues>,
  units: Units,
  locale = "en",
): string {
  const weighted = values.kg !== null && values.kg !== undefined && Number(values.kg) > 0;
  if (values.reps !== null && values.reps !== undefined) {
    return weighted
      ? t("figures.weight_reps", {
          weight: formatWeight(values.kg!, units, locale),
          reps: values.reps,
        })
      : t("figures.reps", { count: values.reps });
  }
  if (values.distance_m !== null && values.distance_m !== undefined) {
    return t("figures.metres", { n: values.distance_m });
  }
  if (values.duration_s !== null && values.duration_s !== undefined) {
    return t("figures.seconds", { n: values.duration_s });
  }
  return weighted ? formatWeight(values.kg!, units, locale) : "";
}

/** A planned target: "8–10", "30–40 s", "250 m", "6 × 20 s / 40 s". */
export function formatTarget(t: TFunction, target: Target): string {
  switch (target.kind) {
    case "reps":
      return target.min === target.max
        ? String(target.min)
        : t("figures.range", { min: target.min, max: target.max });
    case "time":
      return target.min_s === target.max_s
        ? t("figures.seconds", { n: target.min_s })
        : t("figures.seconds_range", { min: target.min_s, max: target.max_s });
    case "distance":
      return t("figures.metres", { n: target.meters });
    case "intervals":
      return t("figures.intervals", {
        rounds: target.rounds,
        work: target.work_s,
        easy: target.easy_s,
      });
  }
}

/** The lines beside − Set and + Set on Lift; null: not shown. */
export interface LiftLines {
  side: string | null;
  set: string;
  partner: string | null;
}

/**
 * What is under the name on Lift (pictures lift-sets-*, lift-one-side-*): "Set 2 of 3" or
 * "Warm-up 1 of 2"; one side at a time "Right side" over "Set 2 of 3, left is next"; in a superset
 * "With Lateral raise" under it.
 */
export function liftLines(t: TFunction, step: StepView, partners: string[]): LiftLines {
  const counts = { n: step.number, count: step.count };
  const set = t(step.kind === "warmup" ? "workout.warmup_of" : "workout.set_of", counts);
  const next = step.nextSide === "right" ? "workout.right_next" : "workout.left_next";
  return {
    side: step.side && t(step.side === "right" ? "workout.side_right" : "workout.side_left"),
    set: step.nextSide ? t(next, { set }) : set,
    // Names exactly as stored, also inside a sentence (ruling R9): changing their case would
    // break "Romanian" or "EZ-bar".
    partner:
      partners.length > 0 ? t("workout.with_partner", { names: joinNames(t, partners) }) : null,
  };
}

/**
 * Last time's set beside today's figures: "75 × 7" (the unit is already beside the figure on
 * screen, picture lift-phone), "12 reps", "35 s".
 */
export function lastFigures(
  t: TFunction,
  last: Partial<SetValues>,
  units: Units,
  locale = "en",
): string {
  if (last.kg && Number(last.kg) > 0 && last.reps !== null && last.reps !== undefined) {
    const weight = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(
      toDisplay(last.kg, units),
    );
    return t("figures.weight_reps", { weight, reps: last.reps });
  }
  return formatSet(t, last, units, locale);
}

/**
 * What comes after the rest (pictures rest-*): "Then 75 kg × 8"; when it is another exercise,
 * its name first, as stored: "Then Shoulder press, 16 kg × 14".
 */
export function thenLine(
  t: TFunction,
  step: StepView,
  units: Units,
  otherExercise: boolean,
  locale = "en",
): string {
  const figures = formatSet(t, step.values, units, locale);
  return otherExercise
    ? t("workout.then_named", { name: step.name, figures })
    : t("workout.then", { figures });
}

/** Exercises done together: "Bench press + Barbell row" (the joiner is in the catalogue). */
export function joinNames(t: TFunction, names: string[]): string {
  return names.reduce(
    (joined, name) => (joined ? t("figures.together", { a: joined, b: name }) : name),
    "",
  );
}

/** "56 minutes", "2 hours 5 minutes", "24 hours"; nothing for no time at all. */
function timeWords(t: TFunction, seconds: number): string | null {
  const minutes = roundedMinutes(seconds);
  if (minutes === 0) return null;
  if (minutes < 60) return t("finish.minutes", { count: minutes });
  const hours = t("finish.hours", { count: Math.floor(minutes / 60) });
  const rest = minutes % 60;
  return rest === 0
    ? hours
    : t("finish.hours_minutes", { hours, minutes: t("finish.minutes", { count: rest }) });
}

/** "3.2 tonnes" (spec §5.2: tons of 2000 lb for pound users); nothing under 0.05. */
function liftedWords(t: TFunction, volumeKg: string, units: Units, locale: string): string | null {
  const amount = lifted(Number(volumeKg).toFixed(3), units);
  if (amount < 0.05) return null;
  const count = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(amount);
  return t(units === "kg" ? "reward.lifted_kg" : "reward.lifted_lb", { count });
}

/** "57 minutes, 24 sets, 4.1 tonnes"; no time and no weight are left out, and `sets` if null. */
export function workoutLine(
  t: TFunction,
  seconds: number,
  { sets, volumeKg }: { sets: number | null; volumeKg: string },
  units: Units,
  locale: string,
): string {
  return [
    timeWords(t, seconds),
    sets !== null ? t("wall.sets", { count: sets }) : null,
    liftedWords(t, volumeKg, units, locale),
  ]
    .filter((part) => part !== null)
    .join(t("reward.list_joiner"));
}
