// What a change to a plan did, in words: "Barbell Squat: rest from 2:00 to 3:00". The server gives
// lines without a sentence (`plans/describe.py`); the words are `plan_change` in the catalogue, the
// weights in the person's unit.
import type { TFunction } from "i18next";

import type { components } from "../../api/schema";
import { britishEnglish } from "../../components/charts/dates";
import type { Units } from "../../lib/units";
import { formatWeight, joinNames } from "../workout/format";
import { formatRest, type NameOf, weekdayName } from "./format";

export type ChangeLine = components["schemas"]["ChangeLine"];
type Figure = string | number | null;

export interface ChangeWords {
  t: TFunction;
  nameOf: NameOf;
  units: Units;
  locale: string;
}

/** One figure of a line as it is read. */
function figure(line: ChangeLine, field: string, value: Figure, words: ChangeWords): string {
  const { t, units, locale } = words;
  if (field === "sets") return String(value);
  if (line.key === "workout_day")
    return value === null ? t("plan_change.no_day") : weekdayName(Number(value), locale);
  if (line.key === "weight" || field === "weight") {
    if (value === null) return t("plan_change.no_weight");
    return formatWeight(String(value), units, locale);
  }
  if (line.key === "rest") return formatRest(Number(value));
  if (field === "kind") return t(value === "circuit" ? "plan_change.circuit" : "plan_change.superset");
  return String(value);
}

export function changeWords(line: ChangeLine, words: ChangeWords): string {
  const { t, nameOf } = words;
  const names = (line.exercises ?? []).map(nameOf);
  const values: Record<string, string> = { exercise: joinNames(t, names) };
  if (line.key === "exercise_swapped") Object.assign(values, { from: names[0], to: names[1] });
  for (const [field, value] of Object.entries(line.values ?? {})) {
    const all = Array.isArray(value) ? value : [value];
    values[field] = all.map((one) => figure(line, field, one, words)).join(", ");
  }
  if (line.key === "more") return t("plan_change.more", { count: Number(values.count) });
  // Which figures a sentence has depends on its key, which the types cannot follow.
  const say = t as (key: string, figures: Record<string, string>) => string;
  const text = say(`plan_change.${line.key}`, values);
  const sets = line.values?.sets;
  if (!Array.isArray(sets)) return text;
  return say(sets.length === 1 ? "plan_change.in_set" : "plan_change.in_sets", { text, sets: values.sets! });
}

/** What a change was in, for "Claude changed {{what}}". */
interface ChangedPlaces {
  workouts: { name: string; weekday: number | null }[];
  whole_plan: boolean;
}

/**
 * "Friday", "Monday and Friday", "Day C" in a plan without weekdays, and "your plan" for more than
 * two workouts or for the plan itself (redesign spec §8.1).
 */
export function changedPlaces(t: TFunction, { workouts, whole_plan }: ChangedPlaces, locale: string) {
  if (whole_plan || workouts.length === 0 || workouts.length > 2) return t("agents.line.your_plan");
  const days = [...workouts].sort((a, b) => (a.weekday ?? 7) - (b.weekday ?? 7));
  const names = days.map(({ name, weekday }) => (weekday === null ? name : weekdayName(weekday, locale)));
  return new Intl.ListFormat(britishEnglish(locale)).format([...new Set(names)]);
}
