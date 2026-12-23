// An exercise's figures. In the sheet (picture edit-exercise-phone) every one has its stepper; in
// the desktop's column (week-desktop) each is a row with its value that opens its steppers in
// place, one row at a time. Sets that do not agree say so and lead to the single sets.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/Icon";
import { Stepper } from "../../components/Stepper";
import { DIFFERENT } from "./allSets";
import type { Figure, FigureStepper } from "./useItemFigures";

interface ItemFiguresProps {
  figures: Figure[];
  /** The desktop's column: values first, a stepper only where it is asked for. */
  column: boolean;
  /** To the single sets, or a superset exercise's own fields. */
  onDifferent: () => void;
}

export function ItemFigures({ figures, column, onDifferent }: ItemFiguresProps) {
  const [open, setOpen] = useState<string | null>(null);
  if (column) {
    return (
      <div className="figures">
        {figures.map((figure) => (
          <ValueRow
            key={figure.key}
            figure={figure}
            open={open === figure.key}
            onToggle={(now) => setOpen(now ? figure.key : null)}
            onDifferent={onDifferent}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="figures">
      {figures.flatMap((figure) =>
        figure.steppers.length === 0
          ? [<WordsRow key={figure.key} label={figure.label} words={figure.words} onClick={onDifferent} />]
          : figure.steppers.map((stepper) => (
              <StepperRow key={stepper.key} stepper={stepper} onDifferent={onDifferent} />
            )),
      )}
    </div>
  );
}

function StepperRow({
  stepper,
  named = true,
  onDifferent,
}: {
  stepper: FigureStepper;
  named?: boolean;
  onDifferent: () => void;
}) {
  const { t } = useTranslation();
  const { less, more, value, onChange } = stepper;
  if (value === DIFFERENT)
    return <WordsRow label={stepper.label} words={t("plan.different")} onClick={onDifferent} />;
  return (
    <div className="figure">
      {named && (
        <span className="figure__label" aria-hidden="true">
          {stepper.label}
        </span>
      )}
      <Stepper
        size="list"
        label={stepper.label}
        step={stepper.step}
        grid={stepper.grid}
        min={stepper.min}
        max={stepper.max}
        unit={stepper.unit}
        format={stepper.format}
        read={stepper.read}
        empty={stepper.empty}
        value={value}
        lessLabel={less}
        moreLabel={more}
        // An emptied field means no planned weight; for the others it means nothing.
        onChange={(next) => {
          // Only weights have parts; the server takes whole sets, reps and seconds.
          if (next !== null) onChange(stepper.unit ? next : Math.round(next));
          else if (stepper.empty) onChange(0);
        }}
      />
    </div>
  );
}

/** A figure that is words here and is changed elsewhere. */
function WordsRow({ label, words, onClick }: { label: string; words: string; onClick: () => void }) {
  return (
    <button type="button" className="figure figure--row" onClick={onClick}>
      <span className="figure__label">{label}</span> <span className="figure__value">{words}</span>
      <Icon name="chevron-right" />
    </button>
  );
}

function ValueRow({
  figure,
  open,
  onToggle,
  onDifferent,
}: {
  figure: Figure;
  open: boolean;
  onToggle: (open: boolean) => void;
  onDifferent: () => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  const steppers = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) steppers.current?.querySelector("input")?.focus();
  }, [open]);
  const agreed = figure.steppers.length > 0 && figure.steppers.every((s) => s.value !== DIFFERENT);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    row.current?.focus();
    onToggle(false);
  };
  if (!agreed) return <WordsRow label={figure.label} words={figure.words} onClick={onDifferent} />;
  return (
    <>
      <button
        ref={row}
        type="button"
        className="figure figure--row"
        aria-expanded={open}
        onClick={() => onToggle(!open)}
      >
        <span className="figure__label">{figure.label}</span>{" "}
        <span className="figure__value">{figure.words}</span>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
      </button>
      {open && (
        // The keys are the steppers' own; only Escape is caught on its way up.
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <div ref={steppers} className="figure__steppers" onKeyDown={onKeyDown}>
          {figure.steppers.map((stepper) => (
            <StepperRow
              key={stepper.key}
              stepper={stepper}
              // A lone stepper is named by the row above it.
              named={figure.steppers.length > 1}
              onDifferent={onDifferent}
            />
          ))}
        </div>
      )}
    </>
  );
}
