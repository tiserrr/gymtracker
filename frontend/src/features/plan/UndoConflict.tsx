// Undoing a change that a later change touched again (spec §9.2, §8): a sheet that says which
// parts were changed again and what each way out does. "Undo anyway" reverses only what is still
// as that change left it; "Restore the plan as it was" puts the whole plan back from the
// snapshot, later edits included. Both are recorded as a new revision, so either can be undone.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";

export type UndoMode = "only_this" | "restore_before";

interface UndoConflictProps {
  /** What was changed again later, in words ("Bench press on Friday"). */
  conflicts: string[];
  onChoose: (mode: UndoMode) => void;
  onCancel: () => void;
  busy?: boolean;
}

export function UndoConflict({ conflicts, onChoose, onCancel, busy = false }: UndoConflictProps) {
  const { t } = useTranslation();
  const heading = useId();
  const choices = [
    {
      label: "history.only_this",
      body: "history.only_this_body",
      variant: "primary",
      onPress: () => onChoose("only_this"),
      waits: true,
    },
    {
      label: "history.restore_before",
      body: "history.restore_before_body",
      variant: "secondary",
      onPress: () => onChoose("restore_before"),
      waits: true,
    },
    {
      label: "history.cancel",
      body: "history.cancel_body",
      variant: "secondary",
      onPress: onCancel,
      waits: false,
    },
  ] as const;
  return (
    <Dialog role="alertdialog" labelledBy={heading} onClose={onCancel}>
      <div className="undo-conflict">
        <h2 id={heading} className="undo-conflict__title">
          {t("history.conflict_heading")}
        </h2>
        <div>
          <p>{t("history.conflict_body")}</p>
          <ul className="undo-conflict__list">
            {conflicts.map((name, i) => (
              <li key={`${name}-${i}`}>{name}</li>
            ))}
          </ul>
        </div>
        {choices.map(({ label, body, variant, onPress, waits }) => (
          <div key={label} className="undo-conflict__choice">
            <Button
              variant={variant}
              block
              busy={waits && busy}
              aria-describedby={`${heading}-${label}`}
              onClick={onPress}
            >
              {t(label)}
            </Button>
            <p id={`${heading}-${label}`} className="undo-conflict__what">
              {t(body)}
            </p>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
