// The Rest field (mist): a big countdown and what comes next (mockup "Rest").
//
// Screen readers: the clock itself is not live (it would talk every second). A separate polite
// live line changes only at 30-second marks and at 10 seconds, and says when the rest is over.
import { useTranslation } from "react-i18next";

import { formatClock } from "../../lib/time";
import type { Units } from "../../lib/units";
import { thenLine } from "./format";
import { FieldHeader } from "./LiftField";
import type { StepView } from "./workoutMachine";

interface RestFieldProps {
  next: StepView;
  remainingS: number;
  totalS: number;
  units: Units;
  timeLeftS: number;
  muted: boolean;
  onToggleMute: () => void;
}

/** The moment worth announcing: every 30 s, then 10 s, then 0 (rest over). */
export function announceMark(remainingS: number): number {
  if (remainingS > 10) return Math.ceil(remainingS / 30) * 30;
  return remainingS > 0 ? 10 : 0;
}

export function RestField({
  next,
  remainingS,
  totalS,
  units,
  timeLeftS,
  muted,
  onToggleMute,
}: RestFieldProps) {
  const { t, i18n } = useTranslation();
  const mark = announceMark(remainingS);
  const share = totalS > 0 ? Math.min(1, remainingS / totalS) : 0;

  return (
    <section className="field field--rest workout__field" aria-labelledby="workout-phase">
      <FieldHeader step={next} timeLeftS={timeLeftS} />
      <div className="workout__grow" />
      <div className="workout__phase-row">
        <h1 id="workout-phase" className="field__title workout__phase">
          {t("workout.rest")}
        </h1>
        <label className="workout__mute">
          <input type="checkbox" checked={muted} onChange={onToggleMute} />
          {t("workout.sound_off")}
        </label>
      </div>
      <p className="workout__clock num" aria-hidden="true">
        {formatClock(remainingS)}
      </p>
      <p className="visually-hidden" aria-live="polite">
        {mark > 0 ? t("workout.rest_left", { time: formatClock(mark) }) : t("workout.rest_over")}
      </p>
      <div className="workout__line" aria-hidden="true">
        <i style={{ transform: `scaleX(${share})` }} />
      </div>
      <p className="workout__say">{thenLine(t, next, units, i18n.language)}</p>
    </section>
  );
}
