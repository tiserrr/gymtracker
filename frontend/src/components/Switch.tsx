// An on/off switch (spec §2.4): 51 × 31, ink when on. The whole row is the target: one button
// with role "switch", named by its label and described by its hint.
import { useId } from "react";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
  /** Stays as it is. It can still be reached and read, so that nobody wonders where it went. */
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, hint, disabled = false }: SwitchProps) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={`${id}-label`}
      aria-describedby={hint ? `${id}-hint` : undefined}
      aria-disabled={disabled || undefined}
      className="switch-row"
      onClick={disabled ? undefined : () => onChange(!checked)}
    >
      <span className="switch-row__text">
        <span id={`${id}-label`} className="switch-row__label">
          {label}
        </span>
        {hint && (
          <span id={`${id}-hint`} className="switch-row__hint">
            {hint}
          </span>
        )}
      </span>
      <span className="switch-row__track" aria-hidden="true" />
    </button>
  );
}
