// "Removed Bench press. Undo", "Copied to Day B. Undo": after a change that is easily made by
// mistake, a short note with a way back. Undo reverses that revision on the server (only that
// change, spec §9.2), so it works even after other edits. It joins the plan's change queue
// (usePlanMutation), so it runs after changes still being sent. The live region is always in
// the page, so screen readers hear the note when it appears. One note at a time.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass } from "../../api/client";
import type { PlanOut } from "../../api/queries";
import { usePlan } from "./planContext";
import type { PlanIntent } from "./usePlanMutation";

const SHOWN_MS = 6000;

interface Note {
  text: string;
  /** Has Undo: the item to go back to, and the revision once the change is saved. */
  undo?: { itemId: string; revisionId: string | null };
}

/** Makes a change and says `text`, with an Undo that goes back to `itemId`. */
export type ChangeWithUndo = (
  intent: PlanIntent,
  text: string,
  itemId: string,
) => Promise<PlanOut | null>;

interface UndoToast {
  withUndo: ChangeWithUndo;
  say: (text: string) => void;
  toast: ReactNode;
}

export function useUndoToast(onUndone: (itemId: string) => void): UndoToast {
  const { t } = useTranslation();
  const { change, undo } = usePlan();
  const [note, setNote] = useState<Note | null>(null);
  // It stays while the pointer is over it or the focus in it, and then has its full time again.
  const [held, setHeld] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!note || held) return;
    const timer = setTimeout(() => setNote(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [note, held]);

  const say = useCallback((text: string) => setNote({ text }), []);

  const withUndo = useCallback<ChangeWithUndo>(
    async (intent, text, itemId) => {
      const waiting: Note = { text, undo: { itemId, revisionId: null } };
      setNote(waiting);
      const saved = await change(intent);
      // Another note may have taken its place meanwhile.
      setNote((now) => {
        if (now !== waiting) return now;
        return saved && { text, undo: { itemId, revisionId: saved.revision_id } };
      });
      return saved;
    },
    [change],
  );

  const takeBack = async ({ itemId, revisionId }: { itemId: string; revisionId: string }) => {
    // The button goes; the note keeps the focus until there is a row for it.
    region.current?.focus();
    say(t("plan.restoring"));
    try {
      await undo(revisionId, "only_this");
      say(t("plan.restored"));
      onUndone(itemId);
    } catch (error) {
      const nothing = error instanceof ApiErrorClass && error.code === "nothing_to_undo";
      say(t(nothing ? "history.nothing_to_undo" : "plan.undo_failed"));
    }
  };

  const toast = (
    <div
      ref={region}
      className="toast-region"
      role="status"
      aria-live="polite"
      tabIndex={-1}
      onFocus={(event) => setHeld(event.target !== region.current)}
      onBlur={() => setHeld(false)}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
    >
      {note && (
        <div className="toast">
          <p className="toast__message">{note.text}</p>
          {note.undo && (
            <button
              type="button"
              className="toast__action"
              disabled={note.undo.revisionId === null}
              onClick={() => {
                const { itemId, revisionId } = note.undo!;
                void takeBack({ itemId, revisionId: revisionId! });
              }}
            >
              {t("plan.undo")}
            </button>
          )}
        </div>
      )}
    </div>
  );
  return { withUndo, say, toast };
}
