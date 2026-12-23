// The prepared workouts of the open plan, one request each: their figures are on the week's rows.
// A workout whose answer fails keeps its planned weights.
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { prepareQuery } from "../../api/queries";
import { preparedWorkout } from "../workout/workoutStore";
import type { Figures } from "./figures";
import type { PlanDocument } from "./ops";
import { planSettled } from "./usePlanMutation";

export function useFigures(
  planId: string,
  doc: PlanDocument | undefined,
  followed: boolean,
): Figures {
  const client = useQueryClient();
  const ids = (doc?.workouts ?? []).map((workout) => workout.id);
  const { figures, answers } = useQueries({
    queries: ids.map((id) => ({ ...prepareQuery(planId, id), retry: false })),
    combine: (results) => ({
      figures: results.flatMap((result) => result.data?.items ?? []),
      // Which workouts have answered, and when.
      answers: results
        .flatMap((result, i) => (result.data ? [`${ids[i]!}@${result.dataUpdatedAt}`] : []))
        .join(","),
    }),
  });

  // The phone keeps the followed plan's workouts for the gym. Today does that when it opens; a
  // change made here must reach those copies without a visit to Today first. An answer that came
  // while a change was being saved is from before it, so the saving is waited for: what is then
  // fresh in memory is taken, and the rest is asked for once, with the screen.
  useEffect(() => {
    if (!followed || !answers) return;
    for (const answer of answers.split(",")) {
      const id = answer.slice(0, answer.lastIndexOf("@"));
      void planSettled(client, planId)
        .then(() => preparedWorkout(planId, id))
        .catch(() => undefined);
    }
  }, [client, planId, followed, answers]);

  return useMemo(() => new Map(figures.map((item) => [item.item_id, item])), [figures]);
}
