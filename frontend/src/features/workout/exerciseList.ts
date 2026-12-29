// The list of all exercises as the workout uses it: finding one in it, and a small one made from
// the prepared workouts for a phone that has not got the list yet (adjust-today design §3, §7).
// Plain data in, data out; keeping it on the phone is offline/exerciseList.ts.
import type { components } from "../../api/schema";
import { incrementFor } from "../../lib/warmup";
import type { PreparedItem, PreparedWorkout } from "./workoutMachine";

export type ListedExercise = components["schemas"]["ListedExercise"];
export type ExerciseDone = NonNullable<ListedExercise["done"]>;

/** As many as the server's search answers. */
const MOST = 50;

/** An apostrophe is no gap: "farmer's" is found as "farmers". */
const wordsOf = (text: string): string[] =>
  text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether the words typed are in this name, also written together or apart ("pull up", "Pullups"). */
function named(name: string, typed: string[]): boolean {
  const joined = typed.join("");
  const words = wordsOf(name);
  return words.some((_, i) => words.slice(i).join("").startsWith(joined));
}

const byName = (a: ListedExercise, b: ListedExercise) => a.name.localeCompare(b.name);

/**
 * The exercises that have every word of `q` at the start of some word of their name or other names,
 * and `muscle` among their main or other muscles. A name also counts when it is only written
 * together or apart ("chinup", "Chin-Up"). The exact name first, then names that start with `q`,
 * then the rest, each by name. Typing errors are not guessed, unlike in the server's search.
 */
export function searchExercises(
  list: ListedExercise[],
  q: string,
  muscle: string | null,
): ListedExercise[] {
  const typed = q.trim().toLowerCase();
  const words = wordsOf(typed);
  if (typed && words.length === 0) return []; // only punctuation: nothing to look for
  const found = list.filter((exercise) => {
    const muscles = [...exercise.primary_muscles, ...exercise.secondary_muscles];
    if (muscle !== null && !muscles.includes(muscle)) return false;
    if (words.length === 0) return true;
    const names = [exercise.name, ...exercise.aliases];
    const has = names.flatMap(wordsOf);
    return (
      words.every((word) => has.some((h) => h.startsWith(word))) ||
      names.some((name) => named(name, words))
    );
  });
  const tier = ({ name }: ListedExercise) => {
    const lower = name.toLowerCase();
    return !typed || lower === typed ? 0 : lower.startsWith(typed) ? 1 : 2;
  };
  return found.sort((a, b) => tier(a) - tier(b) || byName(a, b)).slice(0, MOST);
}

const HELD_FOR: Partial<Record<PreparedItem["suggestion"]["reason"], ExerciseDone["held"]>> = {
  hold_pain: "pain",
  deload: "deload",
};

/**
 * The exercises of the prepared workouts and their substitutes, for a phone without the list. What
 * a prepared workout does not say is left open: other names, the learned pace, a substitute's last
 * time. A substitute's weight step comes from `increments` (the user's settings), else it is the
 * planned exercise's. Of an exercise in several workouts the last one given counts.
 */
export function fromPrepared(
  prepared: Pick<PreparedWorkout, "items">[],
  increments?: Parameters<typeof incrementFor>[1],
): ListedExercise[] {
  const planned = new Map<string, ListedExercise>();
  const substitutes = new Map<string, ListedExercise>();
  for (const item of prepared.flatMap(({ items }) => items)) {
    const { exercise, marks, last, step_kg } = item;
    if (exercise) {
      const held = HELD_FOR[item.suggestion.reason] ?? null;
      const done = marks && { last, marks, held };
      planned.set(exercise.slug, inShort(exercise, step_kg, done));
    }
    for (const sub of item.substitutes) {
      const bests = item.substitute_marks[sub.slug];
      const done = bests ? { last: null, marks: bests, held: sub.held } : null;
      const step = increments ? incrementFor(sub.equipment, increments) : step_kg;
      substitutes.set(sub.slug, inShort(sub, step, done));
    }
  }
  return [...new Map([...substitutes, ...planned]).values()].sort(byName);
}

function inShort(
  exercise: NonNullable<PreparedItem["exercise"]>,
  step_kg: string,
  done: ExerciseDone | null,
): ListedExercise {
  const { slug, name, equipment, measure, is_unilateral, images, is_custom } = exercise;
  const { primary_muscles, secondary_muscles } = exercise;
  return {
    slug,
    name,
    aliases: [],
    equipment,
    measure,
    is_unilateral,
    primary_muscles,
    secondary_muscles,
    images,
    is_custom,
    step_kg,
    pace: null,
    done,
  };
}
