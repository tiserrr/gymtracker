// What a change to a plan did, in words. The server gives lines without a sentence
// (`plans/describe.py`); the words are `plan_change` in the catalogue, the weights in the person's
// unit. Under an exercise's name a line reads "Rest 1:30, was 2:00"; in a sentence it takes the name
// with it: "Lat pulldown rest 1:30, was 2:00".
import type { TFunction } from "i18next";

import type { components } from "../../api/schema";
import { britishEnglish } from "../../components/charts/dates";
import { type ExerciseName, inSentence } from "../../lib/exerciseName";
import type { Units } from "../../lib/units";
import { formatWeight } from "../workout/format";
import { formatRest, weekdayName } from "./format";

export type ChangeLine = components["schemas"]["ChangeLine"];
type Figure = string | number | null;

export interface ChangeWords {
  t: TFunction;
  /** What the exercise is called, and whether the person called it that. */
  exercise: (slug: string) => ExerciseName;
  units: Units;
  locale: string;
}

export const capitalised = (text: string, locale: string) =>
  text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** "leg press and Romanian deadlift", for the middle of a sentence. */
export function namesInSentence(slugs: string[], { exercise, locale }: ChangeWords): string {
  const names = slugs.map((slug) => inSentence(exercise(slug)));
  return new Intl.ListFormat(britishEnglish(locale)).format(names);
}

/** A sentence that opens with an exercise. The person's own name for it stays as it is. */
const opening = (text: string, slug: string | undefined, { exercise, locale }: ChangeWords) =>
  slug && exercise(slug).own ? text : capitalised(text, locale);

const listed = (value: Figure | Figure[] | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/** "60, 62.5 kg", or without the unit for what it was: "was 57.5". */
function weights(all: Figure[], { t, units, locale }: ChangeWords, unit = true): string {
  const last = all.findLastIndex((kg) => kg !== null);
  return all
    .map((kg, index) => {
      if (kg === null) return t("plan_change.no_weight");
      const text = formatWeight(String(kg), units, locale);
      return unit && index === last ? text : text.slice(0, -units.length - 1);
    })
    .join(", ");
}

/** The figures as they stand in the words. */
function figures(line: ChangeLine, words: ChangeWords): Record<string, string> {
  const { t, locale } = words;
  const found: Record<string, string> = {};
  for (const [field, value] of Object.entries(line.values ?? {})) {
    const all = listed(value);
    if (line.key === "weight" && field !== "sets") {
      const isSet = listed(line.values?.to).some((kg) => kg !== null);
      found[field] = weights(all, words, field === "to" || !isSet);
    } else if (field === "weight") found[field] = weights(all, words);
    else if (line.key === "workout_day")
      found[field] = value === null ? t("plan_change.no_day") : weekdayName(Number(value), locale);
    else if (line.key === "rest" && field !== "sets")
      found[field] = all.map((seconds) => formatRest(Number(seconds))).join(", ");
    else if (field === "kind")
      found[field] = t(value === "circuit" ? "plan_change.circuit" : "plan_change.superset");
    else found[field] = all.join(", ");
  }
  return found;
}

/** Which of the texts it is, where one key has several. */
function textOf(line: ChangeLine): string {
  const { from, to, weight } = line.values ?? {};
  if (line.key === "weight") {
    if (listed(to).every((kg) => kg === null)) return "weight_gone";
    if (listed(from).every((kg) => kg === null)) return "weight_set";
  }
  if (line.key === "sets_added" && weight !== null) return "sets_added_weight";
  return line.key;
}

// Which figures a text has depends on its key, which the types cannot follow.
type Say = (key: string, figures: Record<string, string | number>) => string;

/** What was done, to go after a name: "rest 1:30, was 2:00". Without a name: the whole sentence. */
function what(line: ChangeLine, words: ChangeWords): string {
  const say = words.t as Say;
  const values: Record<string, string | number> = figures(line, words);
  const [first, ...others] = line.exercises ?? [];
  if (line.key === "exercise_swapped") values.from = namesInSentence([first!], words);
  if (line.key === "group_made") values.others = namesInSentence(others, words);
  if (line.key === "sets_added") values.number = String(listed(line.values?.sets)[0]);
  const count = line.key === "more" ? line.values?.count : line.values?.to;
  if (["more", "sets", "rounds"].includes(line.key)) values.count = Number(count);
  if (line.key === "reps") values.count = values.to === "1" ? 1 : 2; // "6–8" is not a number
  const text = say(`plan_change.${textOf(line)}`, values);
  const sets = line.key === "sets_added" ? undefined : line.values?.sets;
  if (!Array.isArray(sets)) return text;
  return say(sets.length === 1 ? "plan_change.in_set" : "plan_change.in_sets", {
    text,
    sets: values.sets!,
  });
}

/** Whom a line is about: the exercise that is in the plan now, or all of a superset. */
export const subjectOf = ({ key, exercises = [] }: ChangeLine): string[] =>
  key === "exercise_swapped" ? exercises.slice(1) : exercises;

/** Under the name: "Rest 1:30, was 2:00", "Instead of leg press". */
export const lineUnderName = (line: ChangeLine, words: ChangeWords) =>
  capitalised(what(line, words), words.locale);

/** As a sentence: "Barbell squat instead of leg press". It has no full stop. */
export function lineInSentence(line: ChangeLine, words: ChangeWords): string {
  const slugs = subjectOf(line);
  if (slugs.length === 0) return what(line, words);
  const exercise = namesInSentence(slugs, words);
  const say = words.t as Say;
  const together = ["group_made", "group_split", "group_kind"].includes(line.key);
  const text = together
    ? say(`plan_change.${line.key}_said`, { exercise, ...figures(line, words) })
    : say("plan_change.said", { exercise, what: what(line, words) });
  return opening(text, slugs[0], words);
}

/** What a change was in, for "Claude changed {{what}}". */
export interface ChangedPlaces {
  workouts: { name: string; weekday: number | null }[];
  whole_plan: boolean;
}

/**
 * "Friday", "Monday and Friday", "Day C" in a plan without weekdays; null for more than two
 * workouts or for the plan itself (redesign spec §8.1).
 */
export function placeNames({ workouts, whole_plan }: ChangedPlaces, locale: string): string | null {
  if (whole_plan || workouts.length === 0 || workouts.length > 2) return null;
  const days = [...workouts].sort((a, b) => (a.weekday ?? 7) - (b.weekday ?? 7));
  const names = days.map(({ name, weekday }) => (weekday === null ? name : weekdayName(weekday, locale)));
  return new Intl.ListFormat(britishEnglish(locale)).format([...new Set(names)]);
}

export const changedPlaces = (t: TFunction, change: ChangedPlaces, locale: string) =>
  placeNames(change, locale) ?? t("agents.line.your_plan");
