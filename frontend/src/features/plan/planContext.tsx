// What every part of the plan screens needs: the plan as shown now (with changes not yet
// confirmed), how to change it, the user's units, and exercise names for slugs.
import { useQueries, useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";

import { type ExerciseDetail, exerciseQuery, meQuery, type PlanOut } from "../../api/queries";
import type { Units } from "../../lib/units";
import { type NameOf, slugWords } from "./format";
import { allItems, type PlanDocument } from "./ops";
import type { PlanIntent } from "./usePlanMutation";

export interface PlanContextValue {
  plan: PlanOut;
  change: (intent: PlanIntent) => Promise<PlanOut | null>;
  units: Units;
  nameOf: NameOf;
  exerciseOf: (slug: string) => ExerciseDetail | undefined;
}

const PlanContext = createContext<PlanContextValue | null>(null);
export const PlanProvider = PlanContext.Provider;

export function usePlan(): PlanContextValue {
  const value = useContext(PlanContext);
  if (!value) throw new Error("usePlan outside PlanProvider");
  return value;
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
