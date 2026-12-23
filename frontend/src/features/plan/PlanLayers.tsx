// What opens over the week, the same on the phone and the desktop: the plan's settings, one
// workout's, and on the phone the library.
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { ExerciseSummary } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Sheet } from "../../components/Sheet";
import { leaveField } from "./ItemEditor";
import { LibraryPanel } from "./LibraryPanel";
import type { PlanDocument } from "./ops";
import { usePlan } from "./planContext";
import { SheetNotes, usePlanNotes } from "./planNotes";
import { PlanSettings, WorkoutSettings } from "./PlanSettings";

export type Layer = { kind: "library" | "workout"; workoutId: string } | { kind: "plan" } | null;

/** Whether `layer` is on the screen: a workout's goes with the workout. */
export const isShown = (layer: Layer, doc: PlanDocument): boolean =>
  layer !== null &&
  (layer.kind === "plan" || (doc.workouts ?? []).some((w) => w.id === layer.workoutId));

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
  const { dismissError } = usePlanNotes();
  const close = () => {
    dismissError(); // read here, it must not come again on the page
    leaveField();
    onClose();
  };
  if (!layer) return null;
  // What came back is behind this layer, so the focus stays with the note.
  const notes = <SheetNotes onUndone={() => {}} />;
  if (layer.kind === "plan") {
    return (
      <Dialog full labelledBy={heading} initial={title} onClose={close}>
        <PlanSettings headingId={heading} headingRef={title} />
        <Button variant="primary" block onClick={close}>
          {t("plan.done")}
        </Button>
        {notes}
      </Dialog>
    );
  }
  const workout = (plan.document.workouts ?? []).find((w) => w.id === layer.workoutId);
  if (!workout) return null;
  if (layer.kind === "library") {
    return (
      <Sheet full title={t("plan.add_to_workout", { name: workout.name })} onClose={onClose}>
        <LibraryPanel targetName={workout.name} onAdd={(exercise) => onAdd(workout.id, exercise)} />
        {notes}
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
      {notes}
    </Dialog>
  );
}
