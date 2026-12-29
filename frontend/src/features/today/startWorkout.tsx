// Starting a workout, from Today and from the plan's week, and the one still going on.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import type { Adjustments, PreparedWorkout } from "../workout/workoutMachine";
import { findResumable, preparedWorkout, startWorkout } from "../workout/workoutStore";

interface StartRequest {
  workoutId: string;
  /** From Adjust today: the copy that was adjusted, and how. */
  adjusted?: { prepared: PreparedWorkout; adjustments: Adjustments };
}

/**
 * Starting means: prepare the workout (or take the copy kept offline), create the session on
 * this device, open it. The server hears of it through the offline queue. `ready` is waited for
 * first (changes to the plan still being sent).
 */
export function useStartWorkout(planId: string, ready?: () => Promise<void>) {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async ({ workoutId, adjusted }: StartRequest) => {
      await ready?.();
      const prepared = adjusted?.prepared ?? (await preparedWorkout(planId, workoutId));
      const state = await startWorkout(
        crypto.randomUUID(),
        planId,
        prepared,
        adjusted?.adjustments,
      );
      return state.sessionId;
    },
    onSuccess: (sessionId) => navigate({ to: "/workout/$sessionId", params: { sessionId } }),
  });
}

export type StartWorkout = ReturnType<typeof useStartWorkout>;

/** A Start that failed, said beside what was pressed. */
export function StartFailed() {
  const { t } = useTranslation();
  return (
    <p className="today__start-failed" role="alert">
      {t("today.start_failed")}
    </p>
  );
}

/**
 * An unfinished workout this device holds that the server may not know yet (started offline),
 * checked against the server so a workout finished or deleted elsewhere is not offered.
 */
export function useLocalWorkout(): string | null {
  const local = useQuery({ queryKey: ["local-workout"], queryFn: findResumable, staleTime: 0 });
  return local.data ?? null;
}
