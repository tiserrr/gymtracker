// Changing a logged set (spec §4.3, pictures allsets-*): its own figures with − and + (44 px
// steppers, as inside lists), then Save and Remove set. It knows nothing of the workout, so the
// past-workout sheet (plan 4) uses it too: the caller says what Save and Remove do.
//
// Each figure the set has gets a stepper: weight for a weighted lift (also one logged at 0),
// reps, metres, seconds. A set with both reps and seconds shows both.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Stepper } from "../../components/Stepper";
import { fromDisplay, stepFor, toDisplay, type Units } from "../../lib/units";
import type { SetValues } from "./workoutMachine";

const MAX_KG = 9999;
const MAX_REPS = 1000;
const MAX_METRES = 1_000_000;
const MAX_SECONDS = 36_000;

interface SetEditorProps {
  /** The set's figures as logged (the API's field names) and its exercise's measure. */
  set: SetValues & { measure: string };
  units: Units;
  /** The exercise's weight step in kg; shown in the user's unit. */
  stepKg: number;
  /** What was typed before, when it could not be saved. */
  typed?: Partial<SetValues>;
  /** All its figures, and of them only the ones changed here. */
  onSave: (values: SetValues, changed: Partial<SetValues>) => void;
  onRemove: () => void;
}

export function SetEditor({ set, units, stepKg, typed = {}, onSave, onRemove }: SetEditorProps) {
  const { t } = useTranslation();
  // Only what is changed here is kept: the other figures follow the set, also while this is open.
  const [changed, setChanged] = useState(typed);
  const values: SetValues = {
    kg: set.kg,
    reps: set.reps,
    duration_s: set.duration_s,
    distance_m: set.distance_m,
    ...changed,
  };
  const change = (edit: Partial<SetValues>) => setChanged((now) => ({ ...now, ...edit }));
  const whole = (value: number | null) => (value === null ? null : Math.round(value));
  // It opens under its row, which may be at the foot of the screen: brought into view, Save and
  // all, moving no more than that takes, and at once (nothing here scrolls smoothly).
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces on purpose: a newer browser answers with a promise, which an effect must not return.
    editor.current?.scrollIntoView({ block: "nearest" });
  }, []);
  // One answer per editor: a second tap before it closes must not save or remove again (two
  // removals would show two toasts).
  const answered = useRef(false);
  const once = (act: () => void) => () => {
    if (answered.current) return;
    answered.current = true;
    act();
  };

  return (
    <div ref={editor} className="set-editor">
      <div className="set-editor__figures">
        {(set.kg !== null || set.measure === "weight_reps") && (
          <Stepper
            size="list"
            label={t("workout.weight")}
            unit={units}
            value={toDisplay(values.kg ?? "0", units)}
            step={stepFor(units, stepKg)}
            max={MAX_KG}
            // An emptied weight is no change: a set always keeps a weight once it had one.
            onChange={(value) => value !== null && change({ kg: fromDisplay(value, units) })}
          />
        )}
        {set.reps !== null && (
          <Stepper
            size="list"
            label={t("workout.reps")}
            unit={t("workout.reps")}
            value={values.reps}
            step={1}
            max={MAX_REPS}
            lessLabel={t("workout.fewer_reps")}
            moreLabel={t("workout.more_reps")}
            onChange={(value) => value !== null && change({ reps: whole(value) })}
          />
        )}
        {set.distance_m !== null && (
          <Stepper
            size="list"
            label={t("workout.metres")}
            unit={t("workout.metres_short")}
            value={values.distance_m}
            step={10}
            max={MAX_METRES}
            onChange={(value) => value !== null && change({ distance_m: whole(value) })}
          />
        )}
        {set.duration_s !== null && (
          <Stepper
            size="list"
            label={t("workout.seconds")}
            unit={t("workout.seconds_short")}
            value={values.duration_s}
            step={5}
            max={MAX_SECONDS}
            onChange={(value) => value !== null && change({ duration_s: whole(value) })}
          />
        )}
      </div>
      <div className="set-editor__actions">
        <Button variant="primary" onClick={once(() => onSave(values, changed))}>
          {t("workout.save")}
        </Button>
        <Button variant="danger" onClick={once(onRemove)}>
          {t("workout.remove_set")}
        </Button>
      </div>
    </div>
  );
}
