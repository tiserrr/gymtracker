// What the plan's screens say about weights (spec §7): a row's weight is the best of what the next
// workout suggests, and "You're at 75 kg. Next plate 80 kg" comes from the lift's marks. Both come
// with the prepared workouts; until those are there, and without signal, the planned weight shows.
import type { TFunction } from "i18next";

import type { ExerciseDetail, ExerciseSummary, PreparedWorkout } from "../../api/queries";
import type { components } from "../../api/schema";
import { weightGoal } from "../../lib/plates";
import type { Units } from "../../lib/units";
import { type Increments, incrementFor } from "../../lib/warmup";
import { formatPlateWeight, formatTarget, formatWeight } from "../workout/format";
import { HELD } from "../workout/workoutMachine";
import type { ExerciseItem, GroupItem, GroupMember } from "./ops";

export type PreparedItem = PreparedWorkout["items"][number];
/** The prepared exercises of the plan's workouts, by the id of the item or superset member. */
export type Figures = ReadonlyMap<string, PreparedItem>;
type SubstituteOut = components["schemas"]["SubstituteOut"];
export type Substitute = Pick<SubstituteOut, "slug" | "name" | "reason" | "images" | "is_unilateral">;

/** The step of the smallest plates, when nothing is known of the lift or the user's own. */
const USUAL_STEP_KG = 2.5;

const heaviest = (weights: (string | null | undefined)[]): string | null =>
  weights.reduce<string | null>(
    (best, kg) => (kg && Number(kg) > Number(best ?? 0) ? kg : best),
    null,
  );

/** An answer from before a swap is about another exercise. */
function about(prepared: PreparedItem | undefined, slug: string): PreparedItem | undefined {
  return prepared?.exercise?.slug === slug ? prepared : undefined;
}

/** The weight to show for an exercise. A lift never done has only the plan's, as it is now. */
export function weightOf(
  slug: string,
  id: string,
  plannedKg: string | null,
  figures: Figures,
): string | null {
  const suggestion = about(figures.get(id), slug)?.suggestion;
  if (!suggestion || suggestion.reason === "no_history") return plannedKg;
  return heaviest(suggestion.sets.map((set) => set.kg)) ?? plannedKg;
}

function withWeight(t: TFunction, shape: string, kg: string | null, units: Units, locale: string) {
  return kg ? t("plan.with_weight", { shape, weight: formatWeight(kg, units, locale) }) : shape;
}

/** "3 × 6–8, 75 kg". */
export function itemWords(
  t: TFunction,
  item: ExerciseItem,
  figures: Figures,
  units: Units,
  locale: string,
): string {
  const first = item.sets[0];
  if (!first) return t("plan.no_sets");
  const shape = t("figures.sets_of", {
    count: item.sets.length,
    target: formatTarget(t, first.target),
  });
  const planned = heaviest(item.sets.map((set) => set.weight_kg));
  return withWeight(t, shape, weightOf(item.exercise, item.id, planned, figures), units, locale);
}

/** The same for one exercise of a superset, a set each round. */
export function memberWords(
  t: TFunction,
  group: GroupItem,
  member: GroupMember,
  figures: Figures,
  units: Units,
  locale: string,
): string {
  const shape = t("figures.sets_of", {
    count: group.rounds,
    target: formatTarget(t, member.target),
  });
  const planned = heaviest([member.weight_kg]);
  return withWeight(t, shape, weightOf(member.exercise, member.id, planned, figures), units, locale);
}

/** "You're at 75 kg. Next plate 80 kg"; null for a held lift and one without weight plates. */
export function plateWords(
  t: TFunction,
  prepared: PreparedItem | undefined,
  slug: string,
  units: Units,
  locale: string,
): string | null {
  const lift = about(prepared, slug);
  if (!lift?.marks || HELD.has(lift.suggestion.reason)) return null;
  const goal = weightGoal(lift.marks, lift.exercise!.equipment, units);
  return (
    goal &&
    t("plan.next_plate", {
      now: formatPlateWeight(goal.now, units, locale),
      next: formatPlateWeight(goal.next, units, locale),
    })
  );
}

/** The kilograms one step adds: the lift's own, else the user's for its equipment. */
export function stepKgOf(
  prepared: PreparedItem | undefined,
  slug: string,
  equipment: string | undefined,
  increments: Increments | undefined,
): number {
  const lift = about(prepared, slug);
  if (lift) return Number(lift.step_kg);
  if (equipment === undefined || !increments) return USUAL_STEP_KG;
  return Number(incrementFor(equipment, increments));
}

/** What an exercise can be swapped for: the plan's and the library's, else the library's alone. */
export function substitutesOf(
  prepared: PreparedItem | undefined,
  slug: string,
  exercise: ExerciseDetail | undefined,
  exerciseOf: (slug: string) => ExerciseSummary | undefined,
): Substitute[] {
  const lift = about(prepared, slug);
  if (lift) return lift.substitutes;
  return (exercise?.substitutions ?? []).map(({ slug, name, reason }) => ({
    slug,
    name,
    reason,
    images: exerciseOf(slug)?.images ?? [],
    is_unilateral: exerciseOf(slug)?.is_unilateral ?? false,
  }));
}
