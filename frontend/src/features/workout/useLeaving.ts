// Leaving a workout with changes this phone could not store: they are in memory only, so leaving
// loses them. One place for every way out inside the app (Done, Leave workout, a link, the
// browser's Back): it stands in the router's way. First it tries to save once more, and asks
// (LeaveQuestion) only if that fails or takes too long. Changes that are saved but not sent need
// no question: the queue sends them later.
import { useBlocker } from "@tanstack/react-router";
import { type RefObject, useCallback, useRef, useState } from "react";

import { clearUnsaved } from "../../offline/unsaved";
import { inTime } from "./inTime";
import type { WorkoutState } from "./workoutMachine";
import { mayLoseChanges, savedForLeaving } from "./workoutStore";

export interface Leaving {
  /** The question is open. */
  asking: boolean;
  stay: () => void;
  leaveAnyway: () => void;
}

export function useLeaving(latest: RefObject<WorkoutState>): Leaving {
  // Answers the open question: true stays.
  const [answer, setAnswer] = useState<((stays: boolean) => void) | null>(null);
  // The decision under way, from the tap until the question (if any) is answered.
  const deciding = useRef<Promise<boolean> | null>(null);
  const lastAttempt = useRef(0);

  const decide = useCallback(async (): Promise<boolean> => {
    const id = latest.current.sessionId;
    const saving = savedForLeaving(latest.current);
    if ((await inTime(saving)) || !mayLoseChanges(id)) return false;
    const stays = await new Promise<boolean>((resolve) => {
      setAnswer(() => resolve);
      // A slow save that works after all answers the question itself: leave, as asked.
      void saving.then(
        () => !mayLoseChanges(id) && resolve(false),
        () => undefined,
      );
    });
    setAnswer(null);
    return stays;
  }, [latest]);

  const shouldBlockFn = useCallback(
    async ({ action }: { action: string }) => {
      // A second tap adds nothing to the one under way.
      if (deciding.current && (action === "PUSH" || action === "REPLACE")) return true;
      // Back has already moved the address, so the router must hear the answer for the last one,
      // and only for that: it then puts the address back once, by the whole way. An attempt that
      // a later Back replaced never ends.
      const attempt = ++lastAttempt.current;
      deciding.current ??= decide().finally(() => {
        deciding.current = null;
      });
      const stays = await deciding.current;
      return attempt === lastAttempt.current ? stays : new Promise<boolean>(() => undefined);
    },
    [decide],
  );
  useBlocker({ shouldBlockFn, enableBeforeUnload: false });

  return {
    asking: answer !== null,
    stay: () => answer?.(true),
    leaveAnyway: () => {
      clearUnsaved(latest.current.sessionId); // given up knowingly
      answer?.(false);
    },
  };
}
