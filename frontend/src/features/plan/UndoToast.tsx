// "Removed Bench press. Undo": after a removal, a short note with a way back. Undo reverses
// that revision on the server (only that change, spec §9.2), so it works even after other edits.
// The live region is always in the page, so screen readers hear the note when it appears.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type PlanOut, undoRevision } from "../../api/queries";
import type { PlanIntent } from "./usePlanMutation";

const SHOW_MS = 8000;

interface Note {
  text: string;
  /** Set once the removal is saved; until then Undo waits. */
  revisionId: string | null;
  undoable: boolean;
}

export function useRemoveWithUndo(
  planId: string,
  change: (intent: PlanIntent) => Promise<PlanOut | null>,
) {
  const { t } = useTranslation();
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [note]);

  const remove = useCallback(
    async (intent: PlanIntent, name: string) => {
      setNote({ text: t("plan.removed", { name }), revisionId: null, undoable: true });
      const saved = await change(intent);
      if (saved)
        setNote({ text: t("plan.removed", { name }), revisionId: saved.revision_id, undoable: true });
      else setNote(null);
    },
    [change, t],
  );

  const toast = (
    <div className="undo-toast" role="status" aria-live="polite">
      {note && (
        <div className="undo-toast__note">
          <span>{note.text}</span>
          {note.undoable && (
          <button
            type="button"
            className="undo-toast__button"
            disabled={note.revisionId === null}
            onClick={async () => {
              const revisionId = note.revisionId!;
              setNote({ text: t("plan.restoring"), revisionId: null, undoable: false });
              try {
                await undoRevision(planId, revisionId, "only_this");
                setNote({ text: t("plan.restored"), revisionId: null, undoable: false });
              } catch {
                setNote({ text: t("plan.undo_failed"), revisionId: null, undoable: false });
              }
            }}
          >
            {t("plan.undo")}
          </button>
          )}
        </div>
      )}
    </div>
  );
  return { remove, toast };
}
