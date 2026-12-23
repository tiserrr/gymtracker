// A figure with round − and + buttons on either side (spec §2.4): 56 px in the workout, 44 px
// inside lists. Holding a button repeats after 400 ms, then every 90 ms, and stops at the ends.
// The figure is a text field that opens the number keypad; "62,5" is read as 62.5 and an emptied
// field is no value (null).
import { type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "./Icon";

const FIRST_REPEAT_MS = 400;
const REPEAT_MS = 90;

interface StepperProps {
  value: number | null;
  step: number;
  /** A step goes to the next multiple of `step`: 50 m, then 1, then 50 again and not 51. */
  grid?: boolean;
  min?: number;
  max?: number;
  /** Shown after the figure: "kg", "lb", "reps". */
  unit?: string;
  /** What is being changed, for the field's and the buttons' names: "weight", "reps". */
  label: string;
  size?: "workout" | "list";
  onChange: (value: number | null) => void;
  /** Button names when "Less …"/"More …" reads badly ("Fewer reps"). */
  lessLabel?: string;
  moreLabel?: string;
  /** The figure first, then − and + (the workout, pictures lift-*); else − figure +. */
  figureFirst?: boolean;
  /** How the figure is written ("2:00" for 120 seconds) and what a typed one means. */
  format?: (value: number) => string;
  read?: (typed: string) => number | null | undefined;
  /** The word for no value ("None"), which is then below every figure. */
  empty?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** What a typed figure means: a number, null for an empty field, undefined for nonsense. */
function parse(typed: string): number | null | undefined {
  if (typed.trim() === "") return null;
  const number = Number(typed.trim().replace(",", "."));
  return Number.isNaN(number) ? undefined : number;
}

export function Stepper({
  value,
  step,
  grid = false,
  min = 0,
  max = 9999,
  unit,
  label,
  size = "workout",
  onChange,
  lessLabel,
  moreLabel,
  figureFirst = false,
  format = String,
  read = parse,
  empty,
}: StepperProps) {
  const { t } = useTranslation();
  const id = useId();
  // What the user is typing, or null when not typing. Committed on blur or Enter, so "57." is
  // allowed mid-edit; otherwise the field shows `value`.
  const [draft, setDraft] = useState<string | null>(null);

  // A held button steps from the value it last sent, not from a render that may lag behind.
  const latest = useRef(value);
  latest.current = value;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A press already stepped on pointer down; the click that ends it must not step again.
  const pressed = useRef(false);

  const stop = () => clearTimeout(timer.current);
  // A press that leaves the button or is cancelled sends no click, so the next click is fresh.
  const abandon = () => {
    stop();
    pressed.current = false;
  };
  useEffect(() => stop, []);

  /** One step; false once the value is at the end it was moving towards. */
  const nudge = (direction: 1 | -1): boolean => {
    const from = latest.current ?? min;
    let to = from + direction * step;
    if (grid) to = direction === 1 ? Math.floor(to / step) * step : Math.ceil(to / step) * step;
    // Rounded to the step's precision so 0.1 + 0.2 style float tails never show.
    const next = clamp(Math.round(to * 1000) / 1000, min, max);
    if (latest.current !== null && next === latest.current) return false;
    latest.current = next;
    onChange(next);
    return next !== (direction === 1 ? max : min);
  };

  const press = (direction: 1 | -1) => (event: PointerEvent) => {
    if (event.button > 0) return;
    pressed.current = true;
    stop();
    if (!nudge(direction)) return;
    const repeat = (delay: number) => {
      timer.current = setTimeout(() => {
        if (nudge(direction)) repeat(REPEAT_MS);
      }, delay);
    };
    repeat(FIRST_REPEAT_MS);
  };

  const click = (direction: 1 | -1) => () => {
    // Enter and Space arrive as a click with no press before it.
    if (pressed.current) pressed.current = false;
    else nudge(direction);
  };

  const commit = () => {
    if (draft === null) return;
    const typed = read(draft);
    setDraft(null);
    if (typed !== undefined) onChange(typed === null ? null : clamp(typed, min, max));
  };

  const button = (direction: 1 | -1, name: string) => (
    <button
      type="button"
      className="stepper__button"
      aria-label={name}
      disabled={
        value === null
          ? empty !== undefined && direction === -1
          : direction === 1
            ? value >= max
            : value <= min
      }
      onPointerDown={press(direction)}
      onPointerUp={stop}
      onPointerLeave={abandon}
      onPointerCancel={abandon}
      onClick={click(direction)}
      onKeyDown={(event) => {
        // A press that ended at a limit (no click came) must not swallow the next key.
        if (event.key === "Enter" || event.key === " ") pressed.current = false;
      }}
      // A long press must not open the phone's text menu.
      onContextMenu={(event) => event.preventDefault()}
    >
      <Icon name={direction === 1 ? "plus" : "minus"} />
    </button>
  );

  const less = button(-1, lessLabel ?? t("stepper.less", { label }));
  const more = button(1, moreLabel ?? t("stepper.more", { label }));
  const figure = (
    <span className="stepper__value">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <input
        id={id}
        className="stepper__input"
        inputMode="decimal"
        placeholder={empty}
        value={draft ?? (value === null ? "" : format(value))}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === "Enter" && commit()}
      />
      {unit && !(empty && value === null) && (
        <span className="stepper__unit" aria-hidden="true">
          {unit}
        </span>
      )}
    </span>
  );

  // In the page's order, so Tab goes the way the eye does.
  return figureFirst ? (
    <div className={`stepper stepper--${size} stepper--figure-first`}>
      {figure}
      {less}
      {more}
    </div>
  ) : (
    <div className={`stepper stepper--${size}`}>
      {less}
      {figure}
      {more}
    </div>
  );
}
