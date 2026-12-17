// The Lift field (dusk): what to lift now, in big figures with large -/+ buttons, and a plain
// sentence comparing it with last time (mockup phone-core-screens.html, "Lift").
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";

import { Stepper } from "../../components/Stepper";
import { describeChange } from "../../lib/sentences";
import { roundedMinutes } from "../../lib/time";
import { fromDisplay, stepFor, toDisplay, type Units } from "../../lib/units";
import { SyncBadge } from "../../offline/SyncBadge";
import { stepLabel } from "./format";
import type { AdjustField, StepView } from "./workoutMachine";

interface LiftFieldProps {
  step: StepView;
  units: Units;
  /** Without it no pain is shown, not even as the reason a weight was held (spec §11). */
  healthConsent?: boolean;
  timeLeftS: number;
  onAdjust: (field: AdjustField, value: string | number) => void;
}

export function FieldHeader({ step, timeLeftS }: { step: StepView; timeLeftS: number }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="field__top">
        <p className="field__brand">{step.name}</p>
        <p className="num">{t("workout.min_left", { count: roundedMinutes(timeLeftS) })}</p>
      </div>
      <div className="workout__sub-row">
        <p className="workout__sub">{stepLabel(t, step)}</p>
        <SyncBadge />
      </div>
    </>
  );
}

function Comparison({ step, units }: { step: StepView; units: Units }) {
  const { t, i18n } = useTranslation();
  if (step.kind === "warmup") return <p className="workout__say">{t("workout.warmup_say")}</p>;
  if (step.target.kind !== "reps") return null;
  const today = {
    kg: step.values.kg === null ? undefined : Number(step.values.kg),
    reps: step.values.reps ?? undefined,
  };
  const last = step.last && {
    kg: step.last.kg === null ? undefined : Number(step.last.kg),
    reps: step.last.reps ?? undefined,
  };
  const sentence = describeChange(today, last, units, i18n.language);
  return (
    <p className="workout__say">
      {t(sentence.key as ParseKeys, { ...sentence.values, count: sentence.count })}
    </p>
  );
}

/** Spec §9.5: a weight that was held instead of increased says why. */
function HeldReason({ step, healthConsent }: { step: StepView; healthConsent: boolean }) {
  const { t } = useTranslation();
  if (step.reason === "hold_pain" && healthConsent) {
    return <p className="field__lead">{t("workout.held_pain")}</p>;
  }
  if (step.reason === "deload") return <p className="field__lead">{t("workout.held_deload")}</p>;
  return null;
}

export function LiftField({
  step,
  units,
  healthConsent = false,
  timeLeftS,
  onAdjust,
}: LiftFieldProps) {
  const { t } = useTranslation();
  const { values, target } = step;
  const weighted = values.kg !== null || step.measure === "weight_reps";

  return (
    <section className="field on-dusk workout__field dark" aria-labelledby="workout-phase">
      <FieldHeader step={step} timeLeftS={timeLeftS} />
      <div className="workout__grow" />
      <h1 id="workout-phase" className="field__title workout__phase">
        {t("workout.lift")}
      </h1>
      <div className="workout__figures">
        {weighted && (
          <Stepper
            label={t("workout.weight")}
            unit={units}
            value={toDisplay(values.kg ?? "0", units)}
            step={stepFor(units, Number(step.stepKg))}
            onChange={(value) => value !== null && onAdjust("kg", fromDisplay(value, units))}
          />
        )}
        {values.reps !== null && (
          <Stepper
            label={t("workout.reps")}
            unit={t("workout.reps")}
            value={values.reps}
            step={1}
            min={0}
            max={1000}
            lessLabel={t("workout.fewer_reps")}
            moreLabel={t("workout.more_reps")}
            onChange={(value) => value !== null && onAdjust("reps", Math.round(value))}
          />
        )}
        {values.distance_m !== null && (
          <Stepper
            label={t("workout.metres")}
            unit="m"
            value={values.distance_m}
            step={10}
            max={1_000_000}
            onChange={(value) => value !== null && onAdjust("distance_m", Math.round(value))}
          />
        )}
        {values.reps === null && values.distance_m === null && values.duration_s !== null && (
          <Stepper
            label={t("workout.seconds")}
            unit="s"
            value={values.duration_s}
            step={target.kind === "intervals" ? 30 : 5}
            max={36_000}
            onChange={(value) => value !== null && onAdjust("duration_s", Math.round(value))}
          />
        )}
      </div>
      <Comparison step={step} units={units} />
      <HeldReason step={step} healthConsent={healthConsent} />
    </section>
  );
}
