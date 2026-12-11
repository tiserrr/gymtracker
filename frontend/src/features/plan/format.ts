// Words for the plan screens: weekday names, an item at a glance, muscle names, "2 min ago".
// Every function takes `t` (or a locale), so all text stays in the catalogue or comes from Intl.
import type { TFunction } from "i18next";

import { roundedMinutes } from "../../lib/time";
import { toDisplay, type Units } from "../../lib/units";
import { formatTarget, formatWeight, joinNames } from "../workout/format";
import {
  allItems,
  type PlanDocument,
  type PlanItem,
  sectionsOf,
  type SetPrescription,
} from "./ops";

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** 0 = Monday ... 6 = Sunday (the plan's numbering), in the user's language. */
export function weekdayName(day: number, locale: string, width: "long" | "short" = "long") {
  // 1 January 2024 was a Monday.
  return new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 1 + day)),
  );
}

/** Library muscle names are lower case ("lower back"); shown with a capital. */
export function muscleName(muscle: string): string {
  return muscle.charAt(0).toUpperCase() + muscle.slice(1);
}

/** A slug as words, until the library has answered with the real name. */
export function slugWords(slug: string): string {
  const words = slug.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type NameOf = (slug: string) => string;

/** "3 × 8–12, 50 kg" (weight from the first set that has one). */
export function setsSummary(
  t: TFunction,
  sets: SetPrescription[],
  units: Units,
  locale: string,
): string {
  const first = sets[0];
  if (!first) return t("plan.no_sets");
  const shape = t("figures.sets_of", { count: sets.length, target: formatTarget(t, first.target) });
  const weighted = sets.find((s) => s.weight_kg && Number(s.weight_kg) > 0);
  return weighted
    ? t("plan.with_weight", { shape, weight: formatWeight(weighted.weight_kg!, units, locale) })
    : shape;
}

/** An item's name: the exercise, or "Superset: A + B". */
export function itemName(t: TFunction, item: PlanItem, nameOf: NameOf): string {
  if (item.type === "exercise") return nameOf(item.exercise);
  return t("today.group", {
    kind: t(item.kind === "superset" ? "today.superset" : "today.circuit"),
    names: joinNames(
      t,
      item.members.map((m) => nameOf(m.exercise)),
    ),
  });
}

/** The line under an item's name. */
export function itemSummary(
  t: TFunction,
  item: PlanItem,
  units: Units,
  locale: string,
): string {
  if (item.type === "exercise") return setsSummary(t, item.sets, units, locale);
  return t("plan.group_summary", {
    rounds: t("figures.rounds", { count: item.rounds }),
    rest: formatRest(item.rest_after_round_s),
  });
}

/** 90 -> "1:30". */
export function formatRest(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function minutes(seconds: number | undefined): number | null {
  return seconds === undefined ? null : roundedMinutes(seconds);
}

/** A weight in the user's unit as a plain number for an input ("" when there is none). */
export function weightInput(kg: string | null | undefined, units: Units): string {
  return kg === null || kg === undefined ? "" : String(toDisplay(kg, units));
}

/**
 * What an id in the plan is, in words, for the undo conflict screen: "Bench press on Friday",
 * "Friday", "the plan's settings". Sets and members are named by their exercise. Null for an id
 * that is no longer in the plan.
 */
export function describeId(
  t: TFunction,
  doc: PlanDocument,
  id: string,
  nameOf: NameOf,
): string | null {
  if (id === "plan") return t("history.plan_settings");
  for (const workout of doc.workouts ?? []) {
    if (workout.id === id) return workout.name;
    for (const section of sectionsOf(workout)) {
      if (section.id === id)
        return t("history.in_workout", {
          name: section.name ?? t("history.section"),
          workout: workout.name,
        });
    }
  }
  for (const { workout, item } of allItems(doc)) {
    const inside =
      item.id === id ||
      (item.type === "exercise"
        ? item.sets.some((s) => s.id === id)
        : item.members.some((m) => m.id === id));
    if (inside)
      return t("history.in_workout", { name: itemName(t, item, nameOf), workout: workout.name });
  }
  return null;
}

/** "2 min ago", "yesterday": relative to now, in the user's language. */
export function timeAgo(iso: string, locale: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 7],
    ["week", 4.35],
    ["month", 12],
    ["year", Infinity],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) return format.format(Math.round(value), unit);
    value /= size;
  }
  return format.format(Math.round(value), "year");
}
