// What every part of the plan screens needs: the plan as shown now (with changes not yet
// confirmed), how to change it, the user's units, and exercise names for slugs.
import { useQueries, useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { exerciseInListQuery, type ExerciseSummary, meQuery, type PlanOut } from "../../api/queries";
import type { Units } from "../../lib/units";
import type { Figures } from "./figures";
import { type NameOf, slugWords } from "./format";
import { addWorkout, allItems, newId, type PlanDocument } from "./ops";
import type { PlanIntent } from "./usePlanMutation";

export interface PlanContextValue {
  plan: PlanOut;
  /** Resolves with null when it was not saved; null when there was nothing to change. */
  change: (intent: PlanIntent) => Promise<PlanOut | null> | null;
  units: Units;
  nameOf: NameOf;
  exerciseOf: (slug: string) => ExerciseSummary | undefined;
  /** What the next workouts suggest, by item or superset member; empty until it is known. */
  figures: Figures;
}

const PlanContext = createContext<PlanContextValue | null>(null);
export const PlanProvider = PlanContext.Provider;

export function usePlan(): PlanContextValue {
  const value = useContext(PlanContext);
  if (!value) throw new Error("usePlan outside PlanProvider");
  return value;
}

/**
 * "Add workout": a new workout named "Workout N", added at once. Returns its id (chosen here, so
 * the screen can select it straight away, before the server answers).
 */
export function useAddWorkout(): () => string {
  const { t } = useTranslation();
  const { plan, change } = usePlan();
  return () => {
    const workouts = plan.document.workouts ?? [];
    // The first number from the count on that no workout has.
    let n = workouts.length + 1;
    const numbered = () => t("plan.workout_default", { n });
    while (workouts.some((workout) => workout.name === numbered())) n++;
    const name = numbered();
    const id = newId();
    void change((now) => [addWorkout(now, name, id)]);
    return id;
  };
}

export function useUnits(): Units {
  const { data: me } = useQuery(meQuery);
  return (me?.settings.units as Units | undefined) ?? "kg";
}

function slugsIn(doc: PlanDocument): string[] {
  const slugs = new Set<string>();
  for (const { item } of allItems(doc)) {
    if (item.type === "exercise") slugs.add(item.exercise);
    else item.members.forEach((m) => slugs.add(m.exercise));
  }
  (doc.substitutions ?? []).forEach((s) => slugs.add(s.use));
  return [...slugs].sort();
}

/**
 * Library entries for every exercise in the plan, asked for in one request and cached one by one, so
 * that adding one asks for that one only. `more`: others to be named, such as those that are no
 * longer in it.
 */
export function useExercises(doc: PlanDocument | undefined, more?: string[]) {
  const slugs = useMemo(
    () => [...new Set([...(doc ? slugsIn(doc) : []), ...(more ?? [])])],
    [doc, more],
  );
  const results = useQueries({
    queries: slugs.map((slug) => ({ ...exerciseInListQuery(slug), retry: false })),
  });
  const bySlug = new Map<string, ExerciseSummary>();
  results.forEach((r) => r.data && bySlug.set(r.data.slug, r.data));
  const nameOf: NameOf = (slug) => bySlug.get(slug)?.name ?? slugWords(slug);
  const exerciseOf = (slug: string) => bySlug.get(slug);
  return { nameOf, exerciseOf };
}
