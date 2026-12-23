// What every part of the plan screens needs: the plan as shown now (with changes not yet
// confirmed), how to change it, the user's units, and exercise names for slugs.
import { useQueries, useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { type ExerciseDetail, exerciseQuery, meQuery, type PlanOut } from "../../api/queries";
import type { Units } from "../../lib/units";
import type { Figures } from "./figures";
import { type NameOf, slugWords } from "./format";
import { addWorkout, allItems, newId, type PlanDocument } from "./ops";
import type { UndoMode } from "./UndoConflict";
import type { PlanIntent } from "./usePlanMutation";

export interface PlanContextValue {
  plan: PlanOut;
  change: (intent: PlanIntent) => Promise<PlanOut | null>;
  /** Undo a revision, in the same queue as changes. */
  undo: (revisionId: string, mode: UndoMode) => Promise<PlanOut>;
  units: Units;
  nameOf: NameOf;
  exerciseOf: (slug: string) => ExerciseDetail | undefined;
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
    const name = t("plan.workout_default", { n: (plan.document.workouts ?? []).length + 1 });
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

/** Library entries for every exercise in the plan, one cached request per exercise. */
export function useExercises(doc: PlanDocument | undefined) {
  const slugs = useMemo(() => (doc ? slugsIn(doc) : []), [doc]);
  const results = useQueries({
    queries: slugs.map((slug) => ({ ...exerciseQuery(slug), retry: false })),
  });
  const bySlug = new Map<string, ExerciseDetail>();
  results.forEach((r) => r.data && bySlug.set(r.data.slug, r.data));
  const nameOf: NameOf = (slug) => bySlug.get(slug)?.name ?? slugWords(slug);
  const exerciseOf = (slug: string) => bySlug.get(slug);
  return { nameOf, exerciseOf };
}
