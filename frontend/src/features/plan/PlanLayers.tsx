// What opens over the week, the same on the phone and the desktop: the plan's settings, one
// workout's, and on the phone the library. Also the note of a change that was not saved.
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { type ExerciseSummary, planQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Sheet } from "../../components/Sheet";
import { leaveField } from "./ItemEditor";
import { LibraryPanel } from "./LibraryPanel";
import { usePlan } from "./planContext";
import { PlanSettings, WorkoutSettings } from "./PlanSettings";

export type Layer = { kind: "library" | "workout"; workoutId: string } | { kind: "plan" } | null;

/** A failed save, with a way to get the latest plan. */
export function MutationError({ error, onDismiss }: { error: string | null; onDismiss: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { plan } = usePlan();
  if (!error) return null;
  return (
    <div className="plan-error" role="alert">
      <p>{error}</p>
      <Button
        size="small"
        onClick={() => {
          onDismiss();
          void client.invalidateQueries({ queryKey: planQuery(plan.id).queryKey });
        }}
      >
        {t("plan.reload")}
      </Button>
    </div>
  );
}

interface PlanLayersProps {
  layer: Layer;
  onClose: () => void;
  onAdd: (workoutId: string, exercise: ExerciseSummary) => void;
  onRemoveWorkout: (workoutId: string, name: string) => void;
}

export function PlanLayers({ layer, onClose, onAdd, onRemoveWorkout }: PlanLayersProps) {
  const { t } = useTranslation();
  const { plan } = usePlan();
  const heading = useId();
  // The focus starts on the heading: on a name field a phone's keyboard would come up.
  const title = useRef<HTMLHeadingElement>(null);
  const close = () => {
    leaveField();
    onClose();
  };
  if (!layer) return null;
  if (layer.kind === "plan") {
    return (
      <Dialog full labelledBy={heading} initial={title} onClose={close}>
        <PlanSettings headingId={heading} headingRef={title} />
        <Button variant="primary" block onClick={close}>
          {t("plan.done")}
        </Button>
      </Dialog>
    );
  }
  const workout = (plan.document.workouts ?? []).find((w) => w.id === layer.workoutId);
  if (!workout) return null;
  if (layer.kind === "library") {
    return (
      <Sheet full title={t("plan.add_to_workout", { name: workout.name })} onClose={onClose}>
        <LibraryPanel targetName={workout.name} onAdd={(exercise) => onAdd(workout.id, exercise)} />
      </Sheet>
    );
  }
  return (
    <Dialog full labelledBy={heading} initial={title} onClose={close}>
      <h2 id={heading} ref={title} tabIndex={-1} className="plan-settings__title">
        {workout.name}
      </h2>
      <WorkoutSettings
        workout={workout}
        onRemove={() => onRemoveWorkout(workout.id, workout.name)}
      />
      <Button variant="primary" block onClick={close}>
        {t("plan.done")}
      </Button>
    </Dialog>
  );
}
