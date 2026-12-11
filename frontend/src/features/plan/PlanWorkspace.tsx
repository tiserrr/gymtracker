// The plan workspace on a computer (1100 px and wider; mockup desktop-workspace.html, Plan):
// the exercise library on the left, the whole week in the middle with weekly sets per muscle
// underneath, and the selected thing's details on the right. Times and sets update as you work.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { revisionsQuery } from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { roundedMinutes } from "../../lib/time";
import { timeAgo } from "./format";
import { Inspector, type Selection } from "./Inspector";
import { LibraryPanel } from "./LibraryPanel";
import { MuscleFooter } from "./MuscleFooter";
import {
  addExercise,
  addMember,
  addWorkout,
  findItem,
  itemsOf,
  MAX_GROUP_MEMBERS,
  newId,
  sectionsOf,
} from "./ops";
import { usePlan } from "./planContext";
import { MutationError } from "./PlanEditor";
import { useRemoveWithUndo } from "./UndoToast";
import { WeekColumns } from "./WeekColumns";

export function PlanWorkspace({ error, onDismissError }: { error: string | null; onDismissError: () => void }) {
  const { t, i18n } = useTranslation();
  const { plan, change } = usePlan();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];
  const firstItem = workouts
    .flatMap((w) => sectionsOf(w).flatMap((s) => itemsOf(s)))
    .at(0);
  const [selection, setSelection] = useState<Selection>(
    firstItem ? { kind: "item", id: firstItem.id } : { kind: "plan" },
  );
  const [activeId, setActiveId] = useState<string | null>(workouts[0]?.id ?? null);
  const { remove, toast } = useRemoveWithUndo(plan.id, change);
  const revisions = useQuery(revisionsQuery(plan.id));
  const latest = revisions.data?.at(-1);

  const selectedItem = selection?.kind === "item" ? findItem(doc, selection.id) : undefined;
  const active = workouts.find((w) => w.id === activeId) ?? workouts[0] ?? null;
  // "Add" goes into the selected group (a new member), else to the end of the active workout.
  const group = selectedItem?.item.type === "group" ? selectedItem.item : null;
  const groupFull = group !== null && group.members.length >= MAX_GROUP_MEMBERS;

  // The new workout's id is chosen here, so it is selected at once (and stays the same if the
  // change is applied again after a 409).
  const addWorkoutNamed = () => {
    const name = t("plan.workout_default", { n: workouts.length + 1 });
    const id = newId();
    void change((now) => [addWorkout(now, name, id)]);
    setActiveId(id);
    setSelection({ kind: "workout", id });
  };

  return (
    <div className="plan-ws">
      <header className="plan-ws__bar">
        <h1 className="plan-ws__title">{doc.name}</h1>
        <span className="mute num">
          {t("plan.week_summary", {
            count: workouts.length,
            minutes: roundedMinutes(plan.prediction.week_total_s),
          })}
        </span>
        <span className="plan-ws__spacer mute">
          {latest &&
            t("plan.last_change", {
              who: latest.actor_kind === "user" ? t("history.you") : latest.actor_label,
              when: timeAgo(latest.created_at, i18n.language),
            })}
        </span>
        <Link
          to="/plan/$planId/history"
          params={{ planId: plan.id }}
          className={buttonClass("secondary") + " plan-ws__button"}
        >
          {t("plan.history")}
        </Link>
        <Button
          className="plan-ws__button"
          aria-pressed={selection?.kind === "plan"}
          onClick={() => setSelection({ kind: "plan" })}
        >
          {t("plan.settings")}
        </Button>
        <Button variant="main" className="plan-ws__button" onClick={addWorkoutNamed}>
          {t("plan.add_workout")}
        </Button>
      </header>
      <MutationError error={error} onDismiss={onDismissError} />
      <div className="plan-ws__body">
        <LibraryPanel
          className="plan-ws__library"
          targetName={group ? t("plan.the_group") : (active?.name ?? null)}
          disabledReason={
            active === null
              ? t("plan.add_workout_first")
              : groupFull
                ? t("plan.limit_members_max", { count: MAX_GROUP_MEMBERS })
                : null
          }
          onAdd={(exercise) => {
            if (group) {
              const groupId = group.id;
              void change((now) => {
                const place = findItem(now, groupId);
                return place?.item.type === "group" ? [addMember(place.item, exercise.slug)] : [];
              });
              return;
            }
            if (!active) return;
            const workoutId = active.id;
            const itemId = newId();
            void change((now) => {
              const workout = (now.workouts ?? []).find((w) => w.id === workoutId);
              if (!workout) return [];
              const section = sectionsOf(workout).at(-1);
              if (!section) {
                // A workout with no sections yet gets an unnamed one first.
                const sectionId = `${itemId}-s`;
                return [
                  { op: "insert", parent_id: workoutId, index: 0, entity: { id: sectionId, name: null } },
                  addExercise(sectionId, exercise.slug, 0, itemId),
                ];
              }
              return [addExercise(section.id, exercise.slug, itemsOf(section).length, itemId)];
            });
            setSelection({ kind: "item", id: itemId });
          }}
        />
        <div className="plan-ws__middle">
          {workouts.length === 0 ? (
            <div className="plan-ws__empty">
              <p>{t("plan.no_workouts")}</p>
            </div>
          ) : (
            <WeekColumns
              selectedItemId={selection?.kind === "item" ? selection.id : null}
              activeWorkoutId={active?.id ?? null}
              onSelectItem={(id, workoutId) => {
                setSelection({ kind: "item", id });
                setActiveId(workoutId);
              }}
              onSelectWorkout={(id) => {
                setActiveId(id);
                setSelection({ kind: "workout", id });
              }}
              onRemove={(intent, name) => void remove(intent, name)}
            />
          )}
          <MuscleFooter setsByMuscle={plan.prediction.sets_by_muscle} />
        </div>
        <Inspector
          selection={selection}
          onRemove={(intent, name) => {
            if (selection?.kind === "workout") setSelection(null);
            void remove(intent, name);
          }}
        />
      </div>
      {toast}
    </div>
  );
}
