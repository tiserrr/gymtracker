// All sets (spec §4.3, pictures allsets-*): every exercise with its sets. A logged set opens in
// place to change its figures (Save) or take it out (Remove set, then a toast with Undo); a set
// not logged yet does not open. A removed set is the next one to do again.
//
// Below, under "Change" and the name of the exercise on screen (in a superset only that one):
// Swap exercise, Skip exercise (the screen closes the sheet and shows the next exercise), Do this
// exercise later, Add a note to the last set; then, for the whole workout, Adjust today and Finish
// workout now, asked first. One set more
// or fewer is on Lift. After finishing only Add a set and the note are left, for the last exercise
// with a logged set. A skipped exercise says so with Bring back (spec §8).
//
// The screen puts this in a sheet (a panel on the right on the desktop); Finish's "Nothing
// logged yet" shows it flat. Styles in `styles/workout.css`.
import type { TFunction } from "i18next";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { showNotice } from "../../lib/notices";
import type { Units } from "../../lib/units";
import { lastFigures } from "./format";
import { SetEditor } from "./SetEditor";
import {
  type Block,
  blockSteps,
  canAddSet,
  currentBlockIndex,
  currentMember,
  type Cursor,
  isOut,
  lastTimeFor,
  liveSets,
  type LoggedSet,
  factsOf,
  openSets,
  reduce,
  stepKey,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

/** Events as the screen sends them; it adds the new ids for SET_DONE and ADD_SET. */
export type UiEvent =
  | Exclude<WorkoutEvent, { type: "SET_DONE" } | { type: "ADD_SET" }>
  | { type: "SET_DONE" }
  | { type: "ADD_SET"; blockId?: string };

/**
 * Take a logged set out, with a toast that can put it back (spec §2.4: Undo for 6 seconds).
 * `onUndone` gives the focus a place once Undo, which had it, is gone.
 */
export function removeWithUndo(
  t: TFunction,
  onEvent: (event: UiEvent) => void,
  setId: string,
  onUndone?: () => void,
) {
  onEvent({ type: "SET_REMOVE", setId });
  showNotice({
    message: t("workout.set_removed"),
    about: setId,
    actionLabel: t("workout.undo"),
    onAction: () => {
      onEvent({ type: "SET_RESTORE", setId });
      onUndone?.();
    },
  });
}

/** Skip an exercise, with a toast that can bring it back; `onUndone` as in `removeWithUndo`. */
export function skipWithUndo(
  t: TFunction,
  onEvent: (event: UiEvent) => void,
  exercise: { itemId: string; name: string },
  onUndone?: () => void,
) {
  const { itemId, name } = exercise;
  onEvent({ type: "SKIP_ITEM", itemId });
  showNotice({
    message: t("workout.skipped_named", { name }),
    about: itemId,
    actionLabel: t("workout.undo"),
    onAction: () => {
      onEvent({ type: "UNSKIP_ITEM", itemId });
      onUndone?.();
    },
  });
}

interface AllSetsProps {
  state: WorkoutState;
  units: Units;
  onEvent: (event: UiEvent) => void;
  /** Swap exercise: the screen opens the swap sheet in place of this one. */
  onSwap: () => void;
  /** Adjust today: the screen opens that sheet in place of this one. */
  onAdjust: () => void;
  /** Skip exercise: the screen closes this sheet and skips the exercise on screen. */
  onSkip: () => void;
}

const sameStep = (a: Cursor | null, b: Cursor) =>
  a !== null &&
  a.itemIndex === b.itemIndex &&
  a.memberIndex === b.memberIndex &&
  a.setIndex === b.setIndex &&
  a.side === b.side;

/**
 * Whether an event would change the workout: the reducer refuses what does not apply (a set
 * that is logged cannot go, a started exercise is not moved), so asking it keeps the buttons
 * and the rules from drifting apart. The reducer is pure; the time only stamps the answer.
 */
const changes = (state: WorkoutState, event: WorkoutEvent) => reduce(state, event, 0) !== state;

export function AllSets({ state, units, onEvent, onSwap, onAdjust, onSkip }: AllSetsProps) {
  const { t } = useTranslation();
  const ids = useId();
  const rowId = (key: string) => `${ids}-${key}`;
  const [editing, setEditing] = useState<string | null>(null);

  // Where the focus goes once the next render is on screen: a row whose editor closed.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current === null) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  // Each change acts once: a second tap that lands before the screen is drawn again still sees
  // the same workout, and is dropped.
  const acted = useRef<{ state: WorkoutState; action: string } | null>(null);
  const once = (action: string, act: () => void) => () => {
    if (acted.current?.state === state && acted.current.action === action) return;
    acted.current = { state, action };
    act();
  };

  const logged = new Map(liveSets(state).flatMap((s) => (s.stepKey ? [[s.stepKey, s]] : [])));

  const setRows = (block: Block, itemIndex: number, memberIndex: number) => {
    const exercise = block.members[memberIndex]!;
    const steps = [...blockSteps(block, itemIndex)].filter((c) => c.memberIndex === memberIndex);
    return (
      <ol className="allsets__sets" aria-label={t("workout.sets_caption", { name: exercise.name })}>
        {steps.map((cursor) => {
          const set = exercise.sets[cursor.setIndex]!;
          const key = stepKey(set, cursor.side);
          const done = logged.get(key);
          const now = sameStep(state.cursor, cursor);
          const open = done !== undefined && editing === done.id;
          // A set logged before a swap was another exercise: its own measure and step, and no
          // "last time" of the one now in its place.
          const facts = factsOf(state, done?.slug ?? exercise.slug);
          const same = !done || done.slug === exercise.slug;
          const last = same ? lastTimeFor(state, exercise, set, cursor.side) : undefined;
          return (
            <li
              key={key}
              className={["allsets__set", now && "allsets__set--now", done && "allsets__set--done"]
                .filter(Boolean)
                .join(" ")}
              aria-current={now ? "step" : undefined}
            >
              <SetLine
                id={rowId(key)}
                number={set.index + 1}
                figures={describe(t, done ?? set.values, units, set.kind, cursor.side)}
                note={done?.note ?? null}
                trailing={
                  open
                    ? t("workout.editing")
                    : now
                      ? t("workout.now")
                      : last
                        ? t("workout.last_time", { figures: lastFigures(t, last, units) })
                        : null
                }
                done={done !== undefined}
                expanded={done ? open : undefined}
                onToggle={done ? () => setEditing(open ? null : done.id) : undefined}
              />
              {open && (
                <SetEditor
                  key={done.id}
                  set={{ ...done, measure: facts.measure }}
                  units={units}
                  stepKg={Number(facts.stepKg)}
                  onSave={(values) => {
                    onEvent({ type: "SET_EDIT", setId: done.id, values });
                    setEditing(null);
                    focusNext.current = rowId(key);
                  }}
                  onRemove={() => {
                    removeWithUndo(t, onEvent, done.id, () => {
                      focusNext.current = rowId(key);
                    });
                    setEditing(null);
                    // The row stays, as the next set to do: the focus waits there.
                    focusNext.current = rowId(key);
                  }}
                />
              )}
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <div className="allsets">
      {state.blocks.map((block, itemIndex) => (
        // A heading per exercise names it; no landmark region each (they would crowd the list).
        <section key={block.id} className="allsets__exercise">
          {block.members.map((exercise, memberIndex) => (
            <div
              key={exercise.itemId}
              className={
                exercise.skipped ? "allsets__member allsets__member--skipped" : "allsets__member"
              }
            >
              <div className="allsets__head">
                <h3 className="allsets__name">{exercise.name}</h3>
                {exercise.skipped && (
                  <>
                    <span className="allsets__skipped">{t("workout.skipped")}</span>
                    <button
                      type="button"
                      className="allsets__bring-back"
                      onClick={once(`unskip:${exercise.itemId}`, () =>
                        onEvent({ type: "UNSKIP_ITEM", itemId: exercise.itemId }),
                      )}
                    >
                      {t("workout.bring_back_one")}
                    </button>
                  </>
                )}
              </div>
              {setRows(block, itemIndex, memberIndex)}
            </div>
          ))}
        </section>
      ))}
      <Changes
        state={state}
        onEvent={onEvent}
        onSwap={onSwap}
        onAdjust={onAdjust}
        onSkip={onSkip}
        once={once}
      />
    </div>
  );
}

/** "65 × 8", "40 s, right", "20 × 10, warm-up". */
export function describe(
  t: TFunction,
  values: Parameters<typeof lastFigures>[1],
  units: Units,
  kind: LoggedSet["kind"],
  side: LoggedSet["side"],
): string {
  const figures = lastFigures(t, values, units);
  const what =
    kind === "warmup"
      ? t("workout.warmup_word")
      : side
        ? t(side === "right" ? "workout.side_word_right" : "workout.side_word_left")
        : null;
  return what ? t("workout.with_what", { figures, what }) : figures;
}

/** One set's line: its number (both sides of a set share it), the figures, then what applies. */
export function SetLine({
  id,
  number,
  figures,
  note,
  trailing,
  done,
  expanded,
  onToggle,
}: {
  id: string;
  number: number;
  figures: string;
  /** The set's note, shown under its figures in one quiet line. */
  note: string | null;
  trailing: string | null;
  done: boolean;
  expanded: boolean | undefined;
  onToggle: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const parts = (
    <>
      <span className="allsets__number num">{number}</span>
      <span className="allsets__figures">
        <span className="num">{figures}</span>
        {note && <span className="allsets__note-text">{note}</span>}
      </span>
      {trailing && <span className="allsets__trailing num">{trailing}</span>}
      <span className="allsets__tick">
        {done && (
          <>
            <Icon name="tick" />
            <span className="visually-hidden">{t("workout.logged")}</span>
          </>
        )}
      </span>
    </>
  );
  // A logged set opens in place; one not logged yet is only read (it can take the focus back).
  return onToggle ? (
    <button
      type="button"
      id={id}
      className="allsets__row"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {parts}
    </button>
  ) : (
    <div id={id} className="allsets__row" tabIndex={-1}>
      {parts}
    </div>
  );
}

/** The changes for the exercise on screen, then Finish workout now. */
function Changes({
  state,
  onEvent,
  onSwap,
  onAdjust,
  onSkip,
  once,
}: {
  state: WorkoutState;
  onEvent: (event: UiEvent) => void;
  onSwap: () => void;
  onAdjust: () => void;
  onSkip: () => void;
  once: (action: string, act: () => void) => () => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const [noting, setNoting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const noteButton = useRef<HTMLButtonElement>(null);
  const finishButton = useRef<HTMLButtonElement>(null);
  const keepGoing = useRef<HTMLButtonElement>(null);
  // The button that replaced the one with the focus takes it, once it is on screen.
  const focusNext = useRef<"note" | "finish" | "keep" | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next) ({ note: noteButton, finish: finishButton, keep: keepGoing })[next].current?.focus();
  });

  const index = currentBlockIndex(state);
  const block = state.blocks[index];
  const exercise = currentMember(state);
  // With nothing logged (Finish's "Nothing logged yet") there is nothing to change here.
  if (state.phase === "empty" || !block || !exercise) return null;
  const finished = state.status === "finished";
  const lastSet = liveSets(state)
    .filter((s) => s.itemId === exercise.itemId)
    .at(-1);
  const later = state.blocks.findIndex((b, i) => i > index && !isOut(b));
  const move: WorkoutEvent = { type: "MOVE_ITEM", itemId: block.id, toIndex: later };

  const action = (label: string, onClick: () => void, disabled = false) => (
    <button
      key={label}
      type="button"
      className="allsets__action"
      disabled={disabled}
      onClick={onClick}
    >
      <span>{label}</span>
      <Icon name="chevron-right" />
    </button>
  );

  return (
    <>
      <div className="allsets__change" role="group" aria-labelledby={headingId}>
        <h3 id={headingId} className="allsets__name">
          {t("workout.change_named", { name: exercise.name })}
        </h3>
        <div className="allsets__actions">
          {!finished && [
            action(
              t("workout.swap"),
              once("swap", onSwap),
              openSets(state, exercise).length === 0, // only the other side of a set is left
            ),
            action(t("workout.skip_exercise"), once("skip", onSkip)),
            action(
              t("workout.do_later"),
              once("later", () => onEvent(move)),
              later === -1 || !changes(state, move),
            ),
          ]}
          {finished &&
            action(
              t("workout.add_set"),
              once("add", () => onEvent({ type: "ADD_SET" })),
              !canAddSet(state, block.id),
            )}
          {noting && lastSet ? (
            <NoteEditor
              key={lastSet.id}
              note={lastSet.note}
              onSave={(note) => {
                onEvent({ type: "SET_NOTE", setId: lastSet.id, note });
                setNoting(false);
                focusNext.current = "note";
              }}
              onCancel={() => {
                setNoting(false);
                focusNext.current = "note";
              }}
            />
          ) : (
            <button
              ref={noteButton}
              type="button"
              className="allsets__action"
              disabled={!lastSet}
              onClick={() => setNoting(true)}
            >
              <span>{t("workout.note_last")}</span>
              <Icon name="chevron-right" />
            </button>
          )}
        </div>
      </div>

      {!finished && (
        <div className="allsets__actions allsets__finish">
          {action(t("adjust.title"), once("adjust", onAdjust))}
          {confirming ? (
            <div className="allsets__confirm" role="group" aria-labelledby={`${headingId}-finish`}>
              <p id={`${headingId}-finish`}>{t("workout.finish_confirm")}</p>
              <div className="allsets__buttons">
                <Button
                  ref={keepGoing}
                  onClick={() => {
                    setConfirming(false);
                    focusNext.current = "finish";
                  }}
                >
                  {t("workout.keep_going")}
                </Button>
                <Button onClick={once("finish", () => onEvent({ type: "FINISH" }))}>
                  {t("workout.finish_now")}
                </Button>
              </div>
            </div>
          ) : (
            <button
              ref={finishButton}
              type="button"
              className="allsets__action"
              onClick={() => {
                // Sets are still open while the workout goes on: they would be marked skipped.
                setConfirming(true);
                focusNext.current = "keep";
              }}
            >
              <span>{t("workout.finish_early")}</span>
              <Icon name="chevron-right" />
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The note on the last set: a field, Save note and Cancel, in place of its row. Escape would
 * close the whole sheet, so Cancel is the way back to the list.
 */
function NoteEditor({
  note,
  onSave,
  onCancel,
}: {
  note: string | null;
  onSave: (note: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(note ?? "");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <div className="allsets__note">
      <label htmlFor={id}>{t("workout.note_label")}</label>
      <input
        ref={field}
        id={id}
        type="text"
        maxLength={500}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && onSave(text)}
      />
      <div className="allsets__buttons">
        <Button variant="primary" onClick={() => onSave(text)}>
          {t("workout.save_note")}
        </Button>
        <Button onClick={onCancel}>{t("controls.cancel")}</Button>
      </div>
    </div>
  );
}
