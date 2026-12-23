// Words for the plan screens: weekday names, an item at a glance, muscle names, "2 min ago".
// Every function takes `t` (or a locale), so all text stays in the catalogue or comes from Intl.
import type { TFunction } from "i18next";

import type { RevisionSummary } from "../../api/queries";
import { roundedMinutes } from "../../lib/time";
import { toDisplay, type Units } from "../../lib/units";
import { dayIn } from "../today/offlineToday";
import { formatTarget, formatWeight, joinNames } from "../workout/format";
import {
  allItems,
  type PlanDocument,
  type PlanItem,
  type Section,
  sectionsOf,
  type SetPrescription,
  type Workout,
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

/** Several muscles in sentence case: ["glutes", "lower back"] -> "Glutes, lower back". */
export function muscleList(muscles: string[]): string {
  return muscleName(muscles.join(", "));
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

interface Located {
  workout: Workout;
  /** The item the id is (or is inside); undefined for a workout or section. */
  item?: PlanItem;
  section?: Section;
}

/** Where an id sits in the plan: its workout, and its item if it is (or is inside) one. */
function locate(doc: PlanDocument, id: string): Located | null {
  for (const workout of doc.workouts ?? []) {
    if (workout.id === id) return { workout };
    const section = sectionsOf(workout).find((s) => s.id === id);
    if (section) return { workout, section };
  }
  for (const { workout, item } of allItems(doc)) {
    const inside =
      item.id === id ||
      (item.type === "exercise"
        ? item.sets.some((s) => s.id === id)
        : item.members.some((m) => m.id === id));
    if (inside) return { workout, item };
  }
  return null;
}

function describeLocated(t: TFunction, where: Located, nameOf: NameOf): string {
  if (where.item)
    return t("history.in_workout", { name: itemName(t, where.item, nameOf), workout: where.workout.name });
  if (where.section)
    return t("history.in_workout", {
      name: where.section.name ?? t("history.section"),
      workout: where.workout.name,
    });
  return where.workout.name;
}

/**
 * What an id in the plan is, in words, for the undo conflict screen: "Bench press in Friday",
 * "Friday", "The plan's settings". Sets and members are named by their exercise. Null for an id
 * that is no longer in the plan.
 */
export function describeId(
  t: TFunction,
  doc: PlanDocument,
  id: string,
  nameOf: NameOf,
): string | null {
  if (id === "plan") return t("history.plan_settings");
  const where = locate(doc, id);
  return where ? describeLocated(t, where, nameOf) : null;
}

/**
 * What one revision changed, for "You changed {{what}}": the exercise and its workout when it
 * touched one item ("Barbell Squat in Day A"), the workout when several things in one workout,
 * "the plan's settings" when it touched only the plan's own fields, else "the plan" (several
 * workouts, or nothing still in the plan).
 */
export function revisionSubject(
  t: TFunction,
  doc: PlanDocument,
  touchedIds: string[],
  nameOf: NameOf,
): string {
  const thePlan = t("history.the_plan");
  if (touchedIds.length === 0) return thePlan;
  if (touchedIds.every((id) => id === "plan")) return t("history.the_settings");
  if (touchedIds.includes("plan")) return thePlan;
  const found = touchedIds.map((id) => locate(doc, id)).filter((w): w is Located => w !== null);
  if (found.length === 0) return thePlan;
  const workouts = new Set(found.map((w) => w.workout.id));
  if (workouts.size > 1) return thePlan;
  const items = new Set(found.map((w) => w.item?.id ?? null));
  if (items.size === 1 && found[0]!.item) return describeLocated(t, found[0]!, nameOf);
  return found[0]!.workout.name;
}

/** "You changed Barbell Squat in Day A", named from the plan as it is now. */
export function revisionSentence(
  t: TFunction,
  revision: RevisionSummary,
  doc: PlanDocument | undefined,
  nameOf: NameOf,
) {
  const who = revision.actor_kind === "user" ? t("history.you") : revision.actor_label;
  if (revision.number === 1) return t("history.created", { who });
  if (revision.undoes_revision_id) return t("history.undid", { who });
  const what = doc ? revisionSubject(t, doc, revision.touched_ids, nameOf) : t("history.the_plan");
  return t("history.changed", { who, what });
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

/**
 * When a change was made, as History says it (plan-history-*): how long ago today, then
 * "Yesterday", then the day ("9 Dec", with the year once it is another one).
 */
export function historyWhen(iso: string, locale: string, zone: string, now = Date.now()): string {
  const day = dayIn(zone, Date.parse(iso));
  const today = dayIn(zone, now);
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  let when: string;
  if (day === today) when = timeAgo(iso, locale, now);
  else if (day === yesterday) {
    when = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
  } else {
    const format = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
      timeZone: "UTC",
    });
    // The app's English puts the day first, as the pictures do: "9 Dec" ("Sep", not "Sept").
    if (locale === "en") {
      const parts = format.formatToParts(Date.parse(day));
      const part = (type: string) => parts.find((p) => p.type === type)?.value;
      when = [part("day"), part("month"), part("year")].filter(Boolean).join(" ");
    } else {
      when = format.format(Date.parse(day));
    }
  }
  return when.charAt(0).toLocaleUpperCase(locale) + when.slice(1);
}
