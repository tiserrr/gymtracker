// The whole week in the middle of the plan workspace (mockup desktop-workspace.html, Plan): one
// column per workout with its predicted minutes, section headers, and every item with its own
// minutes and a one-line summary.
//
// Keyboard (one tab stop for all items, "roving" focus):
//   ↑ / ↓        the item above / below (selection follows focus)
//   ← / →        the same row in the workout to the left / right
//   Alt + ↑ / ↓  move the item up / down (into the neighbouring section at an edge)
//   Delete       remove it (with an Undo note)
// Mouse: drag an item to another place or workout (hold Option, Alt on Windows, to copy it
// there instead), or drag an exercise in from the library.
import { type DragEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { PlanOut } from "../../api/queries";
import { itemName, itemSummary, minutes, weekdayName } from "./format";
import type { CopyHandler } from "./ItemEditor";
import { EXERCISE_DRAG } from "./LibraryPanel";
import {
  addExerciseToWorkout,
  copyItem,
  dropExercise,
  findItem,
  itemsOf,
  move,
  moveItem,
  newId,
  type PlanOp,
  removeEntity,
  sectionsOf,
  type Workout,
} from "./ops";
import { usePlan } from "./planContext";
import type { PlanIntent } from "./usePlanMutation";

const ITEM_DRAG = "application/x-gymtracker-item";

interface WeekColumnsProps {
  selectedItemId: string | null;
  activeWorkoutId: string | null;
  onSelectItem: (itemId: string, workoutId: string) => void;
  onSelectWorkout: (workoutId: string) => void;
  onRemove: (intent: PlanIntent, name: string) => void;
  /** Copy with an Undo note: an item dropped with Option held. */
  onCopy: CopyHandler;
}

/** Item ids of a workout, top to bottom, across its sections. */
function columnIds(workout: Workout): string[] {
  return sectionsOf(workout).flatMap((s) => itemsOf(s).map((i) => i.id));
}

const dragKinds = (event: DragEvent) => [...event.dataTransfer.types];

export function WeekColumns({
  selectedItemId,
  activeWorkoutId,
  onSelectItem,
  onSelectWorkout,
  onRemove,
  onCopy,
}: WeekColumnsProps) {
  const { t, i18n } = useTranslation();
  const { plan, change, nameOf, units } = usePlan();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];
  const root = useRef<HTMLDivElement>(null);
  const focusAfterRender = useRef<string | null>(null);

  const rovingId =
    (selectedItemId && findItem(doc, selectedItemId) ? selectedItemId : null) ??
    workouts.map(columnIds).find((ids) => ids.length > 0)?.[0] ??
    null;

  useEffect(() => {
    const id = focusAfterRender.current;
    if (!id) return;
    focusAfterRender.current = null;
    root.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`)?.focus();
  });

  const focusItem = (itemId: string, workoutId: string) => {
    focusAfterRender.current = itemId;
    onSelectItem(itemId, workoutId);
  };

  const onKeyDown = (event: KeyboardEvent, itemId: string, column: number) => {
    const ids = columnIds(workouts[column]!);
    const row = ids.indexOf(itemId);
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      focusAfterRender.current = itemId;
      void change((now) => moveItem(now, itemId, event.key === "ArrowUp" ? -1 : 1));
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = ids[row + (event.key === "ArrowUp" ? -1 : 1)];
      if (next) focusItem(next, workouts[column]!.id);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.key === "ArrowLeft" ? -1 : 1;
      for (let c = column + step; c >= 0 && c < workouts.length; c += step) {
        const other = columnIds(workouts[c]!);
        if (other.length > 0) {
          focusItem(other[Math.min(row, other.length - 1)]!, workouts[c]!.id);
          return;
        }
      }
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      const place = findItem(doc, itemId);
      if (!place) return;
      const neighbour = ids[row + 1] ?? ids[row - 1];
      if (neighbour) focusItem(neighbour, workouts[column]!.id);
      onRemove(() => [removeEntity(itemId)], itemName(t, place.item, nameOf));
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
      onCopy((now) => copyItem(now, itemId, { workoutId, sectionId, index }, copyId), name);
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
    <div
      ref={root}
      className="days"
      style={{ gridTemplateColumns: `repeat(${Math.max(1, workouts.length)}, minmax(220px, 1fr))` }}
    >
      {workouts.map((workout, column) => {
        const sections = sectionsOf(workout);
        const total = minutes(prediction(plan, workout.id));
        return (
          <section
            key={workout.id}
            className={workout.id === activeWorkoutId ? "day day--active" : "day"}
            aria-label={workout.name}
            onDragOver={allowDrop}
            onDrop={(event) => dropOnDay(event, workout)}
          >
            <header className="day__head">
              <button
                type="button"
                className="day__title"
                aria-pressed={workout.id === activeWorkoutId}
                onClick={() => onSelectWorkout(workout.id)}
              >
                <b>{workout.name}</b>
                {doc.schedule === "weekdays" &&
                  workout.weekday !== null &&
                  workout.weekday !== undefined && (
                    <small className="mute">{weekdayName(workout.weekday, i18n.language)}</small>
                  )}
              </button>
              {total !== null && (
                <span className="mute num">{t("figures.minutes", { count: total })}</span>
              )}
            </header>
            {sections.map((section) => (
              <div key={section.id} className="day__section">
                {section.name && <h3 className="day__section-name">{section.name}</h3>}
                <ul className="day__items">
                  {itemsOf(section).map((item, index) => {
                    const itemMin = minutes(plan.prediction.workouts[workout.id]?.by_item[item.id]);
                    const selected = item.id === selectedItemId;
                    return (
                      <li
                        key={item.id}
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
                          data-item-id={item.id}
                          className={selected ? "it it--on" : "it"}
                          tabIndex={item.id === rovingId ? 0 : -1}
                          aria-current={selected || undefined}
                          onClick={() => onSelectItem(item.id, workout.id)}
                          onKeyDown={(event) => onKeyDown(event, item.id, column)}
                        >
                          <b>{itemName(t, item, nameOf)}</b>
                          <span className="mute num">
                            {itemMin !== null && t("figures.minutes", { count: itemMin })}
                          </span>
                          <small>{itemSummary(t, item, units, i18n.language)}</small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {columnIds(workout).length === 0 && <p className="day__empty mute">{t("plan.empty_workout")}</p>}
          </section>
        );
      })}
    </div>
  );
}

function prediction(plan: PlanOut, workoutId: string): number | undefined {
  return plan.prediction.workouts[workoutId]?.total_s;
}
