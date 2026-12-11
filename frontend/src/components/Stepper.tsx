import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

interface StepperProps {
  /** What is being changed, for labels: "weight", "reps". */
  label: string;
  /** Shown after the figure: "kg", "lb", "reps". */
  unit: string;
  value: number;
  step: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
  size?: "large" | "small";
  /** Button names when "Less …"/"More …" reads badly ("Fewer reps"). */
  lessLabel?: string;
  moreLabel?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** A figure that can be typed or nudged with large - and + buttons (spec §9.3). */
export function Stepper({
  label,
  unit,
  value,
  step,
  min = 0,
  max = 9999,
  onChange,
  size = "large",
  lessLabel,
  moreLabel,
}: StepperProps) {
  const { t } = useTranslation();
  const id = useId();
  // What the user is typing, or null when not typing. Committed on blur or Enter, so "57." is
  // allowed mid-edit; otherwise the input shows `value`.
  const [draft, setDraft] = useState<string | null>(null);

  // Rounded to the step's precision so 0.1 + 0.2 style float tails never show.
  const nudge = (direction: 1 | -1) =>
    onChange(clamp(Math.round((value + direction * step) * 1000) / 1000, min, max));

  const commit = () => {
    if (draft === null) return;
    const typed = Number(draft.replace(",", "."));
    setDraft(null);
    if (draft.trim() !== "" && !Number.isNaN(typed)) {
      onChange(clamp(typed, min, max));
    }
  };

  return (
    <div className={size === "small" ? "stepper stepper--small" : "stepper"}>
      <span className="stepper__value">
        <label htmlFor={id} className="visually-hidden">
          {label}
        </label>
        <input
          id={id}
          className="stepper__input"
          inputMode="decimal"
          value={draft ?? String(value)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === "Enter" && commit()}
        />
        <span aria-hidden="true">{unit}</span>
      </span>
      <button
        type="button"
        className="stepper__button"
        aria-label={lessLabel ?? t("stepper.less", { label })}
        onClick={() => nudge(-1)}
        disabled={value <= min}
      >
        <span aria-hidden="true">{"−"}</span>
      </button>
      <button
        type="button"
        className="stepper__button"
        aria-label={moreLabel ?? t("stepper.more", { label })}
        onClick={() => nudge(1)}
        disabled={value >= max}
      >
        <span aria-hidden="true">{"+"}</span>
      </button>
    </div>
  );
}
