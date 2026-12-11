// Small form parts shared by the plan screens. Text and number fields keep what the user types
// locally and save once, when they leave the field (or press Enter), so typing never sends a
// change per keystroke.
import { type ReactNode, useId, useState } from "react";

import { MAX_NAME_LENGTH } from "./ops";

interface NumberFieldProps {
  label: string;
  value: number | null;
  min: number;
  max: number;
  /** Allow an empty field (e.g. no planned weight). */
  optional?: boolean;
  decimals?: boolean;
  onCommit: (value: number | null) => void;
  className?: string;
}

/** A number input that saves on blur or Enter, clamped to the range the server accepts. */
export function NumberField({
  label,
  value,
  min,
  max,
  optional = false,
  decimals = false,
  onCommit,
  className,
}: NumberFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const text = draft.trim().replace(",", ".");
    if (text === "") {
      if (optional && value !== null) onCommit(null);
      return;
    }
    const typed = Number(text);
    if (Number.isNaN(typed)) return;
    const clean = Math.min(max, Math.max(min, decimals ? typed : Math.round(typed)));
    if (clean !== value) onCommit(clean);
  };
  return (
    <div className={["num-field", className].filter(Boolean).join(" ")}>
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <input
        id={id}
        className="num-field__input num"
        inputMode={decimals ? "decimal" : "numeric"}
        value={draft ?? (value === null ? "" : String(value))}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === "Enter" && commit()}
      />
    </div>
  );
}

/** A one-line text input that saves when the user leaves it (empty is refused). */
export function TextField({
  label,
  value,
  maxLength = MAX_NAME_LENGTH,
  onCommit,
  allowEmpty = false,
}: {
  label: string;
  value: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  allowEmpty?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text === undefined || text === value) return;
    if (text === "" && !allowEmpty) return;
    onCommit(text);
  };
  return (
    <div className="num-field num-field--wide">
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <input
        id={id}
        className="num-field__input"
        maxLength={maxLength}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === "Enter" && commit()}
      />
    </div>
  );
}

/** A row with a value and − / + buttons (mockup `.op` on the phone, `.fld` on desktop). */
export function Adjuster({
  label,
  value,
  lessLabel,
  moreLabel,
  onLess,
  onMore,
  lessDisabled = false,
  moreDisabled = false,
  reason,
}: {
  label: string;
  value: ReactNode;
  lessLabel: string;
  moreLabel: string;
  onLess: () => void;
  onMore: () => void;
  lessDisabled?: boolean;
  moreDisabled?: boolean;
  /** Why "more" is not possible (a limit), shown under the row. */
  reason?: string;
}) {
  const reasonId = useId();
  return (
    <div className="adjuster">
      <span className="adjuster__label">{label}</span>
      <button
        type="button"
        className="adjuster__button"
        aria-label={lessLabel}
        disabled={lessDisabled}
        onClick={onLess}
      >
        <span aria-hidden="true">{"−"}</span>
      </button>
      <b className="adjuster__value num" aria-live="polite">
        {value}
      </b>
      <button
        type="button"
        className="adjuster__button"
        aria-label={moreLabel}
        aria-describedby={moreDisabled && reason ? reasonId : undefined}
        disabled={moreDisabled}
        onClick={onMore}
      >
        <span aria-hidden="true">{"+"}</span>
      </button>
      {moreDisabled && reason && (
        <p id={reasonId} className="adjuster__reason">
          {reason}
        </p>
      )}
    </div>
  );
}

/** An on/off switch (mockup `.tog`): a button with role="switch". */
export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="switch" onClick={onChange}>
      <span>{label}</span>
      <i aria-hidden="true" />
    </button>
  );
}

/** A text area that saves when the user leaves it. */
export function TextArea({
  label,
  value,
  maxLength,
  onCommit,
  rows = 3,
  hint,
}: {
  label: string;
  value: string;
  maxLength: number;
  onCommit: (value: string) => void;
  rows?: number;
  hint?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="text-field">
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <textarea
        id={id}
        className="text-field__input"
        rows={rows}
        maxLength={maxLength}
        aria-describedby={hint ? `${id}-hint` : undefined}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== value) onCommit(draft);
          setDraft(null);
        }}
      />
      {hint && (
        <p id={`${id}-hint`} className="form-field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}


/** A date input that saves when the user leaves it (empty clears it). */
export function DateField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string | null;
  onCommit: (value: string | null) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="num-field">
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <input
        id={id}
        type="date"
        className="num-field__input"
        value={draft ?? value ?? ""}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== (value ?? "")) onCommit(draft || null);
          setDraft(null);
        }}
      />
    </div>
  );
}
