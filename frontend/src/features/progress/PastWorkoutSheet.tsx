// A past workout opened from Progress (spec §4.6, picture past-workout-phone): from a stack of the
// Wall or a row of a lift's recent sessions. Its sets read as in All sets and open in place; at the
// end it can be deleted. Where it is kept and how a change is stored: pastWorkout.ts.
//
// `PastWorkouts` stands around the view and holds the open sheet, so that the sheet stays when a
// change empties what it was opened from.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass } from "../../api/client";
import { DELETED_KEY } from "../../api/progress";
import { deleteSession, exerciseQuery, meQuery } from "../../api/queries";
import { calendarDay, formatDayMonth, notThisYear } from "../../components/charts/dates";
import { ConfirmDelete, DeletedNote } from "../../components/ConfirmDelete";
import { Sheet } from "../../components/Sheet";
import { Toast } from "../../components/Toast";
import { showNotice } from "../../lib/notices";
import type { Units } from "../../lib/units";
import type { Increments } from "../../lib/warmup";
import { deletedByUser, WorkoutDeleted } from "../../offline/marks";
import { onQueueChange } from "../../offline/queue";
import { syncNow } from "../../offline/sync";
import { onUnsavedChange } from "../../offline/unsaved";
import { useUnsaved } from "../../offline/useUnsaved";
import { stepKgOf } from "../plan/figures";
import { slugWords } from "../plan/format";
import { describe, SetLine } from "../workout/AllSets";
import { lastFigures, workoutLine } from "../workout/format";
import { SetEditor } from "../workout/SetEditor";
import type { LoggedSet, SetValues } from "../workout/workoutMachine";
import { Answer } from "./parts";
import {
  editPastSet,
  type PastExercise,
  pastHereQuery,
  pastServerQuery,
  type PastWorkout,
  pastWorkout,
  type PastWorkoutId,
  removePastSet,
  restorePastSet,
} from "./pastWorkout";

/** What the opener knows of the workout: its day, and mostly its name. */
interface Opened {
  id: string;
  date: string;
  name?: string;
}

const OpenContext = createContext<(workout: Opened) => void>(() => undefined);
export const useOpenWorkout = () => useContext(OpenContext);

const NONE: ReadonlySet<string> = new Set();

/** The workouts deleted here: gone from the screen before the server's figures follow. */
export function useDeletedWorkouts(): ReadonlySet<string> {
  return useQuery({ queryKey: DELETED_KEY, queryFn: deletedByUser }).data ?? NONE;
}

interface Removed {
  workout: PastWorkoutId;
  set: LoggedSet;
}

export function PastWorkouts({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [title, setTitle] = useState("");
  const [asking, setAsking] = useState(false);
  const [deleted, setDeleted] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);

  // The focus goes back to the opener by itself; if that is gone, to the view's heading.
  const view = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !opened && document.activeElement === document.body) {
      const heading = view.current!.querySelector<HTMLElement>("h2");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
    wasOpen.current = opened !== null;
  }, [opened]);

  const open = (workout: Opened) => {
    setDeleted(null);
    setOpened(workout);
  };
  const offerUndo = (removed: Removed, message: string) =>
    showNotice({
      message,
      actionLabel: t("workout.undo"),
      onAction: () => {
        restorePastSet(removed.workout, removed.set).then(
          () => void syncNow(),
          (error: unknown) =>
            error instanceof WorkoutDeleted
              ? showNotice({ message: t("progress.workout_deleted") })
              : offerUndo(removed, t("sync.unsaved")),
        );
      },
    });
  const close = (gone: boolean) => {
    setOpened(null);
    setRemoved(null);
    // The sheet's own note goes with it: Undo stays for its time at the foot of the screen, unless
    // the workout is gone and there is nothing left to put a set back into.
    if (removed && !gone) offerUndo(removed, t("workout.set_removed"));
  };

  return (
    <OpenContext value={open}>
      {deleted !== null && <DeletedNote name={deleted} />}
      <div ref={view}>{children}</div>
      {opened &&
        // In place of the sheet, not over it: Escape would close both.
        (asking ? (
          <ConfirmDelete
            question={t("finish.delete_question")}
            body={t("progress.workout_delete_body")}
            confirmLabel={t("finish.delete_confirm")}
            remove={() => deleteSession(opened.id)}
            onClose={() => setAsking(false)}
            onDeleted={() => {
              setAsking(false);
              setRemoved(null);
              setOpened(null);
              setDeleted(title);
            }}
          />
        ) : (
          <PastWorkoutSheet
            opened={opened}
            removed={removed?.set ?? null}
            onRemoved={setRemoved}
            onClose={close}
            onDelete={(named) => {
              setTitle(named);
              setAsking(true);
            }}
          />
        ))}
    </OpenContext>
  );
}

interface PastWorkoutSheetProps {
  opened: Opened;
  /** The set taken out last, while Undo is offered. */
  removed: LoggedSet | null;
  onRemoved: (removed: Removed | null) => void;
  /** `gone`: the sheet said that the workout was deleted. */
  onClose: (gone: boolean) => void;
  onDelete: (title: string) => void;
}

function PastWorkoutSheet({ opened, removed, onRemoved, onClose, onDelete }: PastWorkoutSheetProps) {
  const { t, i18n } = useTranslation();
  const { id } = opened;
  const client = useQueryClient();
  const here = useQuery(pastHereQuery(id));
  const elsewhere = here.data !== undefined && here.data.state === null;
  const server = useQuery({ ...pastServerQuery(id), enabled: elsewhere });
  const [deletedNow, setDeletedNow] = useState(false);

  // Every change on this phone, and every set that is sent, is read again.
  useEffect(() => {
    const again = () => void client.invalidateQueries({ queryKey: pastHereQuery(id).queryKey });
    const stops = [onQueueChange(again), onUnsavedChange(again)];
    return () => stops.forEach((stop) => stop());
  }, [client, id]);

  // An older answer stays when asking again fails, but not when the workout is gone.
  const missing =
    elsewhere && server.error instanceof ApiErrorClass && server.error.status === 404;
  const gone = deletedNow || missing;
  const workout = pastWorkout(here.data, server.data);
  const day = calendarDay(opened.date);
  const date = formatDayMonth(day, i18n.language, notThisYear(day));
  const name = opened.name ?? workout?.name;
  const title = name ? t("progress.workout_title", { name, date }) : date;

  return (
    <Sheet title={title} onClose={() => onClose(gone)} side>
      {gone ? (
        <p role="status">{t("progress.workout_deleted")}</p>
      ) : workout ? (
        <Sets
          workout={workout}
          removed={removed}
          onRemoved={onRemoved}
          onGone={() => setDeletedNow(true)}
          onDelete={() => onDelete(title)}
        />
      ) : elsewhere ? (
        <Answer query={server}>{() => null}</Answer>
      ) : (
        <Answer query={here}>{() => null}</Answer>
      )}
    </Sheet>
  );
}

interface SetsProps extends Pick<PastWorkoutSheetProps, "removed" | "onRemoved"> {
  workout: PastWorkout;
  /** A change was refused: the workout was deleted, say in another tab. */
  onGone: () => void;
  onDelete: () => void;
}

/** What could not be stored: the editor, which answers once, opens anew with it. */
interface Unstored {
  setId: string;
  attempt: number;
  typed: Partial<SetValues>;
}

function Sets({ workout, removed, onRemoved, onGone, onDelete }: SetsProps) {
  const { t, i18n } = useTranslation();
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  const ids = useId();
  const rowId = (setId: string) => `${ids}-${setId}`;
  const deleteId = `${ids}-delete`;
  const [editing, setEditing] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [unstored, setUnstored] = useState<Unstored | null>(null);
  const unsaved = useUnsaved(workout.id);
  const notStored = failed || unsaved;
  const { amount } = workout;

  // Where the focus goes once it is on screen: the row whose editor closed, or a set put back.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const next = focusNext.current && document.getElementById(focusNext.current);
    if (!next) return;
    next.focus();
    focusNext.current = null;
  });

  /**
   * Store a change, then send it. Null if that failed, which is said: `onNotStored` is called if this
   * phone could not store it, not if the workout is gone.
   */
  const store = async (act: () => Promise<LoggedSet>, onNotStored?: () => void) => {
    try {
      const stored = await act();
      setFailed(false);
      setUnstored(null);
      void syncNow();
      return stored;
    } catch (error) {
      if (error instanceof WorkoutDeleted) onGone();
      else {
        setFailed(true);
        onNotStored?.();
      }
      return null;
    }
  };

  const keep = (setId: string, typed: Partial<SetValues>) =>
    setUnstored((before) => ({ setId, typed, attempt: (before?.attempt ?? 0) + 1 }));

  const save = async (set: LoggedSet, values: Partial<SetValues>) => {
    const stored = await store(() => editPastSet(workout, set, values));
    focusNext.current = rowId(set.id);
    if (stored) setEditing(null);
    else keep(set.id, values);
  };

  const remove = async (set: LoggedSet) => {
    const rows = workout.exercises.flatMap((exercise) => exercise.sets.map((row) => row.set.id));
    const at = rows.indexOf(set.id);
    const beside = rows[at + 1] ?? rows[at - 1];
    const stored = await store(() => removePastSet(workout, set));
    if (!stored) {
      focusNext.current = rowId(set.id);
      keep(set.id, {});
      return;
    }
    focusNext.current = beside ? rowId(beside) : deleteId;
    setEditing(null);
    onRemoved({ workout, set: stored });
  };

  const undo = async (set: LoggedSet) => {
    const stored = await store(
      () => restorePastSet(workout, set),
      () => onRemoved({ workout, set }), // the note went with the tap: it can be tried again
    );
    if (stored) focusNext.current = rowId(stored.id);
  };

  return (
    <div className="past-workout">
      <div className="past-workout__line">
        <p className="num">
          {workoutLine(t, workout.seconds, { ...amount, sets: amount.sets || null }, units, i18n.language)}
        </p>
        {/* Its words also keep its place (progress.css): the rows stay where they are. */}
        <p role="status" className="past-workout__note" data-room={t("sync.not_synced")}>
          {workout.unsent && !notStored && <span>{t("sync.not_synced")}</span>}
        </p>
      </div>
      {workout.loggedBy && (
        <p className="past-workout__by">{t("wall.logged_by", { name: workout.loggedBy })}</p>
      )}
      {notStored && (
        <p role="alert" className="past-workout__alert">
          {t("sync.unsaved")}
        </p>
      )}
      {workout.exercises.map((exercise) => (
        <Exercise
          key={exercise.key}
          exercise={exercise}
          units={units}
          increments={me?.settings.increments as Increments | undefined}
          rowId={rowId}
          editing={editing}
          unstored={unstored}
          onToggle={(setId) => {
            setFailed(false);
            setUnstored(null);
            setEditing(editing === setId ? null : setId);
          }}
          onSave={(set, values) => void save(set, values)}
          onRemove={(set) => void remove(set)}
        />
      ))}
      <div className="allsets__actions allsets__finish">
        <button id={deleteId} type="button" className="allsets__action" onClick={onDelete}>
          {t("finish.delete")}
        </button>
      </div>
      {removed && (
        <div className="sheet-notes sheet-notes--on">
          <div className="toast-region">
            <Toast
              key={removed.updatedAt}
              message={t("workout.set_removed")}
              actionLabel={t("workout.undo")}
              onAction={() => void undo(removed)}
              onGone={() => onRemoved(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

interface ExerciseProps {
  exercise: PastExercise;
  units: Units;
  increments: Increments | undefined;
  rowId: (setId: string) => string;
  editing: string | null;
  unstored: Unstored | null;
  onToggle: (setId: string) => void;
  onSave: (set: LoggedSet, values: Partial<SetValues>) => void;
  onRemove: (set: LoggedSet) => void;
}

function Exercise(props: ExerciseProps) {
  const { exercise, units, increments, rowId, editing, unstored, onToggle, onSave, onRemove } = props;
  const { t, i18n } = useTranslation();
  const { slug } = exercise;
  const library = useQuery({ ...exerciseQuery(slug), enabled: exercise.lift === undefined });
  const lift = exercise.lift ?? library.data;
  const name = lift?.name ?? slugWords(slug);
  return (
    <section className="allsets__exercise">
      <div className="allsets__head">
        <h3 className="allsets__name">{name}</h3>
      </div>
      {/* Safari drops the list role from a list without list styles, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ol role="list" className="allsets__sets" aria-label={t("workout.sets_caption", { name })}>
        {exercise.sets.map(({ set, last }) => {
          const open = editing === set.id;
          const again = unstored?.setId === set.id ? unstored : null;
          return (
            <li key={set.id} className="allsets__set allsets__set--done">
              <SetLine
                id={rowId(set.id)}
                number={set.setIndex + 1}
                figures={describe(t, set, units, set.kind, set.side)}
                note={set.note}
                trailing={
                  open
                    ? t("workout.editing")
                    : last
                      ? t("workout.last_time", { figures: lastFigures(t, last, units, i18n.language) })
                      : null
                }
                done
                expanded={open}
                onToggle={() => onToggle(set.id)}
              />
              {open && (
                <SetEditor
                  key={again?.attempt ?? 0}
                  set={{ ...set, measure: lift?.measure ?? "" }}
                  typed={again?.typed}
                  units={units}
                  stepKg={stepKgOf(undefined, slug, lift?.equipment, increments)}
                  onSave={(_, changed) => onSave(set, changed)}
                  onRemove={() => onRemove(set)}
                />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
