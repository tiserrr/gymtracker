// "Adjust" beside Start (pictures today-adjust-phone, adjust-today-desktop): opens the sheet that
// leaves out, swaps and adds exercises, and starts the workout with that.
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import type { Units } from "../../lib/units";
import { AdjustSheet } from "../workout/AdjustSheet";
import { createWorkout, type PreparedWorkout, type WorkoutState } from "../workout/workoutMachine";
import { useStartWorkout } from "./startWorkout";

interface AdjustTodayProps {
  planId: string;
  workoutId: string;
  /** The workout as Today shows it. */
  prepared: PreparedWorkout;
  units: Units;
  size: "small" | "regular";
}

export function AdjustToday({ planId, workoutId, prepared, units, size }: AdjustTodayProps) {
  const { t } = useTranslation();
  // The copy it was opened with: what Today loads meanwhile does not change it under the user.
  const [open, setOpen] = useState<WorkoutState | null>(null);
  const start = useStartWorkout(planId);
  return (
    <>
      <Button
        size={size}
        aria-haspopup="dialog"
        onClick={() => {
          start.reset(); // a start that failed last time is not said again
          setOpen(createWorkout({ sessionId: "", planId, prepared }));
        }}
      >
        {t("adjust.open")}
      </Button>
      {/* In the body: Start's dock, where the button is on the phone, lies under the tab bar. */}
      {open &&
        createPortal(
          <AdjustSheet
            state={open}
            units={units}
            busy={start.isPending}
            failed={start.isError}
            onDone={(adjustments) =>
              start.mutate({ workoutId, adjusted: { prepared: open.prepared, adjustments } })
            }
            onCancel={() => setOpen(null)}
          />,
          document.body,
        )}
    </>
  );
}
