// Figures as words for the workout screens: "52.5 kg × 8", "3 × 8–10", "Then 52.5 kg for 8 reps".
// Every function takes `t`, so all text stays in the i18n catalogue.
import type { TFunction } from "i18next";

import type { components } from "../../api/schema";
import { toDisplay, type Units } from "../../lib/units";
import type { SetValues, StepView, Target } from "./workoutMachine";

type PlanItem =
  components["schemas"]["ExerciseItem-Output"] | components["schemas"]["GroupItem-Output"];

export function formatWeight(kg: string, units: Units, locale = "en"): string {
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(
    toDisplay(kg, units),
  );
  return `${amount} ${units}`;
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

/** A plan item at a glance: "3 × 8–10", or for a group "3 rounds". */
export function formatItem(t: TFunction, item: PlanItem): string {
  if (item.type === "group") return t("figures.rounds", { count: item.rounds });
  const first = item.sets[0];
  if (!first) return "";
  return t("figures.sets_of", { count: item.sets.length, target: formatTarget(t, first.target) });
}

/** Where the user is in the exercise: "Set 2 of 3", "Warm-up 1 of 2", "Round 1 of 3, right side". */
export function stepLabel(t: TFunction, step: StepView): string {
  const where =
    step.kind === "warmup"
      ? t("workout.warmup_of", { n: step.number, count: step.count })
      : step.group
        ? t("workout.round_of", { n: step.number, count: step.count })
        : t("workout.set_of", { n: step.number, count: step.count });
  if (step.side === null) return where;
  const side = t(step.side === "right" ? "workout.side_right" : "workout.side_left");
  return t("workout.with_side", { set: where, side });
}

/** A name inside a sentence: "Lateral raise" becomes "lateral raise"; "EZ-bar curl" stays. */
export function inSentence(name: string, locale = "en"): string {
  const [first = "", second = ""] = name;
  if (second !== second.toLocaleLowerCase(locale)) return name;
  return first.toLocaleLowerCase(locale) + name.slice(1);
}

/**
 * The line under the name on Lift (picture lift-*): "Set 2 of 3", "Warm-up 1 of 2", with the
 * side and the superset partners when they apply: "Set 2 of 3, superset with lateral raise".
 */
export function liftLine(t: TFunction, step: StepView, partners: string[], locale = "en"): string {
  const where =
    step.kind === "warmup"
      ? t("workout.warmup_of", { n: step.number, count: step.count })
      : t("workout.set_of", { n: step.number, count: step.count });
  const withSide =
    step.side === null
      ? where
      : t("workout.with_side", {
          set: where,
          side: t(step.side === "right" ? "workout.side_right" : "workout.side_left"),
        });
  if (partners.length === 0) return withSide;
  const names = joinNames(
    t,
    partners.map((name) => inSentence(name, locale)),
  );
  return t("workout.superset_with", { set: withSide, names });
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

/** What comes after the rest: "Then 52.5 kg for 8 reps", "Then 12 reps", "Then 40 s". */
export function thenLine(t: TFunction, step: StepView, units: Units, locale = "en"): string {
  const { kg, reps } = step.values;
  if (reps !== null) {
    return kg !== null && Number(kg) > 0
      ? t("workout.then_weight", { kg: formatWeight(kg, units, locale), count: reps })
      : t("workout.then_reps", { count: reps });
  }
  return t("workout.then_figure", { figure: formatSet(t, step.values, units, locale) });
}

/** Exercises done together: "Bench press + Barbell row" (the joiner is in the catalogue). */
export function joinNames(t: TFunction, names: string[]): string {
  return names.reduce(
    (joined, name) => (joined ? t("figures.together", { a: joined, b: name }) : name),
    "",
  );
}
