// What the week says after a change: "Removed Bench press. Undo", "Sets: 4. Undo", and when one was
// not saved. The note is about the latest change only: the next one takes its place or takes it
// away, so Undo (that change alone, spec §9.2) never has later work to step on. It joins the plan's
// change queue, so it runs after changes still being sent.
//
// Both are on the page, or in the sheet while one is open, where Tab and screen readers get to
// them. What is heard waits until the figures stop changing: quick steps are one sentence.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass } from "../../api/client";
import type { PlanOut } from "../../api/queries";
import { MutationError } from "./MutationError";
import { ANSWER_LOST, type PlanIntent, type usePlanMutation } from "./usePlanMutation";

const SHOWN_MS = 6000;
const SAID_AFTER_MS = 500;

interface Undoable {
  /** The item to go back to. */
  itemId: string;
  saved: Promise<PlanOut | null>;
}

interface Note {
  text: string;
  undo?: Undoable;
  /** Until what it says is over, however long that takes: without signal nothing is known yet. */
  stays?: boolean;
}

/** Makes a change and says `text`, with an Undo that goes back to `itemId`. */
export type ChangeWithUndo = (intent: PlanIntent, text: string, itemId: string) => void;

interface PlanNotes {
  change: ReturnType<typeof usePlanMutation>["change"];
  withUndo: ChangeWithUndo;
  say: (text: string) => void;
  note: Note | null;
  /** Undo what the note is about. True once it is undone. */
  takeBack: (undo: Undoable) => Promise<boolean>;
  /** The note stays while the pointer is over it or the focus in it. */
  hold: (held: boolean) => void;
  /** True the first time it is asked about a note: it was not said yet. */
  notSaid: (note: Note) => boolean;
  error: string | null;
  dismissError: () => void;
  /** It is not known whether a change was saved, and the way to ask now. */
  unsure: boolean;
  checkNow: () => Promise<void>;
}

const NotesContext = createContext<PlanNotes | null>(null);
export const NotesProvider = NotesContext.Provider;

export function usePlanNotes(): PlanNotes {
  const value = useContext(NotesContext);
  if (!value) throw new Error("usePlanNotes outside NotesProvider");
  return value;
}

/** The notes of one plan's week, over its queue of changes. */
export function useNotesOf({
  change: make,
  undo,
  error,
  dismissError,
  unsure,
  checkNow,
}: ReturnType<typeof usePlanMutation>): PlanNotes {
  const { t } = useTranslation();
  const [note, setNote] = useState<Note | null>(null);
  const [held, hold] = useState(false);
  const lastSaid = useRef<Note | null>(null);

  useEffect(() => {
    if (!note || note.stays || held) return;
    const timer = setTimeout(() => setNote(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [note, held]);

  const say = useCallback((text: string) => setNote({ text }), []);

  const change = useCallback<PlanNotes["change"]>(
    (intent) => {
      const saved = make(intent);
      if (saved) setNote(null);
      return saved;
    },
    [make],
  );

  const withUndo = useCallback<ChangeWithUndo>(
    (intent, text, itemId) => {
      const saved = make(intent);
      if (!saved) return;
      const made: Note = { text, undo: { itemId, saved } };
      setNote(made);
      // Not saved: the error says so. Another note may have taken its place meanwhile.
      void saved.then((plan) => plan ?? setNote((now) => (now === made ? null : now)));
    },
    [make],
  );

  const takeBack = useCallback<PlanNotes["takeBack"]>(
    async ({ saved }) => {
      const waiting: Note = { text: t("plan.restoring"), stays: true };
      // Unless a newer note has taken its place.
      const then = (next: Note | null) => setNote((now) => (now === waiting ? next : now));
      setNote(waiting);
      const plan = await saved;
      if (!plan) {
        then(null);
        return false;
      }
      try {
        await undo(plan.revision_id, "only_this");
        then({ text: t("plan.restored") });
        return true;
      } catch (failed) {
        const code = failed instanceof ApiErrorClass && failed.code;
        if (code === "nothing_to_undo") then({ text: t("history.nothing_to_undo") });
        else then({ text: t(code === ANSWER_LOST ? "plan.undo_unknown" : "plan.undo_failed") });
        return false;
      }
    },
    [t, undo],
  );

  const notSaid = useCallback((asked: Note) => {
    if (lastSaid.current === asked) return false;
    lastSaid.current = asked;
    return true;
  }, []);

  return useMemo(
    () => ({
      change,
      withUndo,
      say,
      note,
      takeBack,
      hold,
      notSaid,
      error,
      dismissError,
      unsure,
      checkNow,
    }),
    [change, withUndo, say, note, takeBack, notSaid, error, dismissError, unsure, checkNow],
  );
}

/** The note where it is shown; `onUndone` takes the focus to what came back. */
export function PlanNote({ onUndone }: { onUndone: (itemId: string) => void }) {
  const { t } = useTranslation();
  const { note, takeBack, hold, notSaid } = usePlanNotes();
  const [said, setSaid] = useState<Note | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const message = useId();

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => notSaid(note) && setSaid(note), SAID_AFTER_MS);
    return () => clearTimeout(timer);
  }, [note, notSaid]);
  // Gone with its sheet, it cannot be let go of any more.
  useEffect(() => () => hold(false), [hold]);

  const onUndo = async (undo: Undoable) => {
    // The button goes; the note keeps the focus until there is a row for it.
    region.current?.focus();
    const undone = await takeBack(undo);
    const at = document.activeElement;
    const waited = at === region.current || at === document.body;
    if (undone && waited) onUndone(undo.itemId);
  };
  return (
    <div
      ref={region}
      className="toast-region"
      tabIndex={-1}
      onFocus={(event) => hold(event.target !== region.current)}
      onBlur={() => hold(false)}
      onMouseEnter={() => hold(true)}
      onMouseLeave={() => hold(false)}
    >
      {/* Always there, so that a screen reader hears the note when it comes. */}
      <p className="visually-hidden" role="status">
        {note && said === note ? note.text : ""}
      </p>
      {note && (
        <div className="toast">
          <p id={message} className="toast__message" aria-hidden="true">
            {note.text}
          </p>
          {note.undo && (
            <button
              type="button"
              className="toast__action"
              aria-describedby={message}
              onClick={() => void onUndo(note.undo!)}
            >
              {t("plan.undo")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The error and the note at the foot of an open sheet. `keepRoom` holds their place also while there
 * is nothing to say: a note that came over the controls would take the next tap of a quick row.
 */
export function SheetNotes({
  keepRoom = false,
  onUndone,
}: {
  keepRoom?: boolean;
  onUndone: (itemId: string) => void;
}) {
  const { note, error } = usePlanNotes();
  const classes = ["sheet-notes"];
  if (keepRoom) classes.push("sheet-notes--room");
  if (note || error) classes.push("sheet-notes--on");
  return (
    <div className={classes.join(" ")}>
      <MutationError />
      <PlanNote onUndone={onUndone} />
    </div>
  );
}
