// "Adjust" beside Start (pictures today-adjust-phone, adjust-today-desktop): opens the sheet that
// leaves out, swaps and adds exercises, and starts the workout with that.
import { useState } from "react";

import type { Units } from "../../lib/units";
import { AdjustSheet } from "../workout/AdjustSheet";
import { createWorkout, type PreparedWorkout, type WorkoutState } from "../workout/workoutMachine";
import { useStartWorkout } from "./startWorkout";

/**
 * The sheet belongs to the screen, not to its button, which moves between the dock and the toolbar
 * as the window changes. It keeps the workout it was opened with: what Today loads meanwhile, even
 * another workout, does not change it under the user.
 */
export function useAdjustToday(planId: string, units: Units) {
  const [open, setOpen] = useState<{ workoutId: string; state: WorkoutState } | null>(null);
  const start = useStartWorkout(planId);
  return {
    open: (workoutId: string, prepared: PreparedWorkout) => {
      start.reset(); // a start that failed last time is not said again
      setOpen({ workoutId, state: createWorkout({ sessionId: "", planId, prepared }) });
    },
    sheet: open && (
      <AdjustSheet
        state={open.state}
        units={units}
        busy={start.isPending}
        failed={start.isError}
        onDone={(adjustments) =>
          start.mutate({
            workoutId: open.workoutId,
            adjusted: { prepared: open.state.prepared, adjustments },
          })
        }
        onCancel={() => setOpen(null)}
      />
    ),
  };
}
