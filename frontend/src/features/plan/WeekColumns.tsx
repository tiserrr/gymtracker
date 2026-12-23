// The days in the middle of the desktop's week (picture week-desktop): a column per workout with its
// line, section names and rows. The selected row has the two arrows. Many workouts scroll sideways
// here, never the page.
//
// Keyboard (one tab stop for all items, "roving" focus):
//   ↑ / ↓        the item above / below (selection follows focus)
//   ← / →        the same row in the workout to the left / right
//   Alt + ↑ / ↓  move the item up / down (into the neighbouring section at an edge)
//   Delete       remove it (with an Undo note)
// Mouse: drag an item to another place or workout (hold Option, Alt on Windows, to copy it
// there instead), or drag an exercise in from the library.
import { type DragEvent, type KeyboardEvent, type RefObject, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/Icon";
import { itemWords } from "./figures";
import { groupSummary, rowName } from "./format";
import { EXERCISE_DRAG } from "./LibraryPanel";
import { MoveArrows } from "./MoveArrows";
import {
  addExerciseToWorkout,
  copyItem,
  dropExercise,
  findItem,
  itemsOf,
  move,
  newId,
  type PlanOp,
  sectionsOf,
  type Workout,
} from "./ops";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";
import { rowOf, type useMoves } from "./weekFocus";

const ITEM_DRAG = "application/x-gymtracker-item";

interface WeekColumnsProps {
  /** Holds the rows, for the focus to find them (weekFocus.ts). */
  root: RefObject<HTMLDivElement | null>;
  selectedItemId: string | null;
  moves: ReturnType<typeof useMoves>;
  lineOf: (workout: Workout) => string;
  onSelect: (itemId: string) => void;
  /** Select an item and take the focus to it. */
  onGoTo: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  onSettings: (workoutId: string) => void;
  onAddTo: (workoutId: string) => void;
}

/** Item ids of a workout, top to bottom, across its sections. */
function columnIds(workout: Workout): string[] {
  return sectionsOf(workout).flatMap((s) => itemsOf(s).map((i) => i.id));
}

/**
 * Bring a day into view whole: the selected row's arrows are at its end. Only the days scroll, the
 * page stays where it is.
 */
function showDay(days: HTMLElement, day: Element): void {
  const view = days.getBoundingClientRect();
  const at = day.getBoundingClientRect();
  if (at.right > view.right) days.scrollLeft += at.right - view.right;
  else if (at.left < view.left) days.scrollLeft -= view.left - at.left;
}

const dragKinds = (event: DragEvent) => [...event.dataTransfer.types];

export function WeekColumns({
  root,
  selectedItemId,
  moves,
  lineOf,
  onSelect,
  onGoTo,
  onRemove,
  onSettings,
  onAddTo,
}: WeekColumnsProps) {
  const { t, i18n } = useTranslation();
  const { plan, change, nameOf, units, figures } = usePlan();
  const { withUndo } = usePlanNotes();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];

  const rovingId =
    (selectedItemId && findItem(doc, selectedItemId) ? selectedItemId : null) ??
    workouts.map(columnIds).find((ids) => ids.length > 0)?.[0] ??
    null;

  useLayoutEffect(() => {
    const day = selectedItemId && rowOf(root, selectedItemId)?.closest(".week-column");
    if (root.current && day) showDay(root.current, day);
  }, [root, selectedItemId]);

  const onKeyDown = (event: KeyboardEvent, itemId: string, column: number) => {
    const ids = columnIds(workouts[column]!);
    const row = ids.indexOf(itemId);
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      moves.moveBy(itemId, event.key === "ArrowUp" ? -1 : 1, ".week-item__open");
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = ids[row + (event.key === "ArrowUp" ? -1 : 1)];
      if (next) onGoTo(next);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.key === "ArrowLeft" ? -1 : 1;
      for (let c = column + step; c >= 0 && c < workouts.length; c += step) {
        const other = columnIds(workouts[c]!);
        if (other.length > 0) {
          onGoTo(other[Math.min(row, other.length - 1)]!);
          return;
        }
      }
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onRemove(itemId);
    }
  };

  /**
   * Drop on a day: a library exercise goes to its end (see addExerciseToWorkout, which gives an
   * empty day a section first); a moved item goes to the end of its last section.
   */
  const dropOnDay = (event: DragEvent, workout: Workout) => {
    const slug = event.dataTransfer.getData(EXERCISE_DRAG);
    if (slug) {
      event.preventDefault();
      const workoutId = workout.id;
      const itemId = newId();
      void change((now) => addExerciseToWorkout(now, workoutId, slug, itemId));
      return;
    }
    const lastSection = sectionsOf(workout).at(-1);
    if (lastSection) drop(event, workout.id, lastSection.id, itemsOf(lastSection).length);
  };

  /**
   * Drop at `index` of `sectionId`: an exercise from the library, or an item moved here (copied
   * here with Option held, everything on it kept).
   */
  const drop = (event: DragEvent, workoutId: string, sectionId: string, index: number) => {
    const slug = event.dataTransfer.getData(EXERCISE_DRAG);
    const itemId = event.dataTransfer.getData(ITEM_DRAG);
    if (!slug && !itemId) return;
    event.preventDefault();
    event.stopPropagation();
    if (slug) {
      const itemId = newId();
      void change((now) => dropExercise(now, workoutId, sectionId, index, slug, itemId));
      return;
    }
    if (event.altKey) {
      const copyId = newId();
      const name = workouts.find((w) => w.id === workoutId)?.name ?? "";
      withUndo(
        (now) => copyItem(now, itemId, { workoutId, sectionId, index }, copyId),
        t("plan.copied", { workout: name }),
        itemId,
      );
      return;
    }
    void change((now): PlanOp[] => {
      const place = findItem(now, itemId);
      if (!place) return [];
      // Counted after taking the item out, as the server does.
      const sameList = place.section.id === sectionId;
      const at = sameList && place.index < index ? index - 1 : index;
      if (sameList && at === place.index) return [];
      return [move(itemId, sectionId, at)];
    });
  };
  const allowDrop = (event: DragEvent) => {
    const kinds = dragKinds(event);
    if (!kinds.includes(EXERCISE_DRAG) && !kinds.includes(ITEM_DRAG)) return;
    event.preventDefault();
    // The pointer shows a copy while Option is held over the week.
    if (kinds.includes(ITEM_DRAG)) event.dataTransfer.dropEffect = event.altKey ? "copy" : "move";
  };

  return (
    <div ref={root} className="week-days">
      <p className="visually-hidden" role="status">
        {moves.said}
      </p>
      {workouts.map((workout, column) => {
        const line = lineOf(workout);
        return (
          <section
            key={workout.id}
            className="week-column"
            aria-label={workout.name}
            data-day={workout.id}
            onDragOver={allowDrop}
            onDrop={(event) => dropOnDay(event, workout)}
          >
            <h2 className="week-column__title">
              <button
                type="button"
                className="week-column__settings"
                title={t("plan.workout_settings")}
                aria-haspopup="dialog"
                onClick={() => onSettings(workout.id)}
              >
                {workout.name}
              </button>
            </h2>
            <p className="week-column__line">{line}</p>
            {sectionsOf(workout).map((section) => (
              <div key={section.id} className="week-column__section">
                {section.name && <h3 className="week-day__section-name">{section.name}</h3>}
                <ul className="week-column__items">
                  {itemsOf(section).map((item, index) => {
                    const selected = item.id === selectedItemId;
                    const classes = ["week-item"];
                    if (selected) classes.push("week-item--on");
                    if (item.id === moves.markedId) classes.push("week-item--moved");
                    return (
                      <li
                        key={item.id}
                        data-item-id={item.id}
                        className={classes.join(" ")}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData(ITEM_DRAG, item.id);
                          event.dataTransfer.effectAllowed = "copyMove";
                        }}
                        onDragOver={allowDrop}
                        onDrop={(event) => drop(event, workout.id, section.id, index)}
                      >
                        <button
                          type="button"
                          className="week-item__open"
                          tabIndex={item.id === rovingId ? 0 : -1}
                          aria-current={selected || undefined}
                          onClick={() => onSelect(item.id)}
                          onKeyDown={(event) => onKeyDown(event, item.id, column)}
                        >
                          <span className="week-item__name">{rowName(t, item, nameOf)}</span>{" "}
                          <span className="week-item__words">
                            {item.type === "exercise"
                              ? itemWords(t, item, figures, units, i18n.language)
                              : groupSummary(t, item)}
                          </span>
                        </button>
                        {selected && <MoveArrows item={item} onMove={moves.moveBy} />}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {columnIds(workout).length === 0 && (
              <p className="week-day__empty">{t("today.empty")}</p>
            )}
            <button type="button" className="week-column__add" onClick={() => onAddTo(workout.id)}>
              <Icon name="plus" />
              {t("plan.add_exercise")}
            </button>
          </section>
        );
      })}
    </div>
  );
}
