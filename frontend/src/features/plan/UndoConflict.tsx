// Undoing a change that a later change touched again (spec §9.2): say which parts were changed
// again, and offer the two ways out. "Undo, keep newer edits" reverses only what is still as
// that change left it; "Restore plan as it was before" puts the whole plan back from the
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
  return (
    <Dialog role="alertdialog" labelledBy={heading} onClose={onCancel}>
      <div className="undo-conflict">
        <h2 id={heading} className="undo-conflict__title">
          {t("history.conflict_heading")}
        </h2>
        <div className="undo-conflict__box">
          <p>{t("history.conflict_body")}</p>
          <ul className="undo-conflict__list">
            {conflicts.map((name, i) => (
              <li key={`${name}-${i}`}>{name}</li>
            ))}
          </ul>
        </div>
        <dl className="undo-conflict__choices">
          <dt>{t("history.only_this")}</dt>
          <dd className="mute">{t("history.only_this_body")}</dd>
          <dt>{t("history.restore_before")}</dt>
          <dd className="mute">{t("history.restore_before_body")}</dd>
        </dl>
        <div className="undo-conflict__actions">
          <Button variant="primary" busy={busy} onClick={() => onChoose("only_this")}>
            {t("history.only_this")}
          </Button>
          <Button busy={busy} onClick={() => onChoose("restore_before")}>
            {t("history.restore_before")}
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            {t("history.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
