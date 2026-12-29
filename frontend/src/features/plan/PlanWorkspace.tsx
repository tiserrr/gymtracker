// The plan's week from 1100 px (spec §7, picture week-desktop): the library, a column per workout
// and the selected exercise. What the picture leaves out is in one quiet row under them, then the
// weekly sets per muscle. Times and sets update as you work.
import { Link, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, buttonClass } from "../../components/Button";
import { Page } from "../placeholders/Page";
import { ItemColumn } from "./ItemEditor";
import { LibraryPanel } from "./LibraryPanel";
import { MutationError } from "./MutationError";
import { MuscleFooter } from "./MuscleFooter";
import {
  addExerciseToWorkout,
  addMember,
  findItem,
  itemsOf,
  MAX_GROUP_MEMBERS,
  newId,
  removeEntity,
  sectionsOf,
  type Workout,
} from "./ops";
import { useAddWorkout, usePlan } from "./planContext";
import { isShown, type Layer, PlanLayers } from "./PlanLayers";
import { PlanNote, usePlanNotes } from "./planNotes";
import { StartWorkout } from "./StartWorkout";
import { useItemActions } from "./useItemActions";
import { useTodaysAnswer } from "./useTodaysAnswer";
import { useWeekWords } from "./useWeekWords";
import { WeekColumns } from "./WeekColumns";
import { openerOf, useFocusSoon, useMoves } from "./weekFocus";

const firstItemOf = (workout: Workout | undefined) =>
  workout && sectionsOf(workout).flatMap(itemsOf)[0]?.id;

export function PlanWorkspace({ notice }: { notice?: ReactNode }) {
  const { t } = useTranslation();
  const { plan, change } = usePlan();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];
  const { subtitle, lineOf } = useWeekWords(false);
  const { today, coming } = useTodaysAnswer();
  const { day } = useSearch({ strict: false }) as { day?: string };
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [layer, setLayer] = useState<Layer>(null);
  // Undefined until it is known what to begin with: the day asked for, else today's, else the first.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const byId = (id: string | null | undefined) => workouts.find((w) => w.id === id);
  const todays = today?.workouts[0]?.workout_id;
  const begin =
    firstItemOf(byId(day)) ??
    firstItemOf(byId(todays)) ??
    workouts.map(firstItemOf).find(Boolean) ??
    null;
  // Kept from then on: moving the first exercise down must not select the one now above it.
  if (picked === undefined && begin && (day || !coming)) setPicked(begin);
  const selectedId = picked === undefined ? begin : picked;
  const place = (selectedId && findItem(doc, selectedId)) || null;

  const focusSoon = useFocusSoon();
  const moves = useMoves(root);
  const column = (workoutId: string) =>
    root.current?.querySelector<HTMLElement>(`[data-day="${CSS.escape(workoutId)}"]`) ?? null;
  const select = (id: string | null) => {
    setPicked(id);
    setAddingTo(null);
  };
  const goTo = (id: string) => {
    select(id);
    focusSoon(() => openerOf(root, id) ?? column(id)?.querySelector("button") ?? null);
  };
  const { withUndo } = usePlanNotes();
  const actions = useItemActions({
    removed: (next, workoutId) => {
      if (next) goTo(next);
      else {
        select(null);
        focusSoon(() => column(workoutId)?.querySelector<HTMLElement>(".week-column__add") ?? null);
      }
    },
    paired: goTo,
    split: goTo,
  });

  const arrivedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!day || arrivedAt.current === day) return;
    arrivedAt.current = day;
    column(day)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  // An exercise goes into the selected superset, else to the end of the workout chosen with its
  // "Add exercise" or of the selected exercise's.
  const target = byId(addingTo) ?? place?.workout ?? workouts[0] ?? null;
  const group = !addingTo && place?.item.type === "group" ? place.item : null;
  const groupFull = group !== null && group.members.length >= MAX_GROUP_MEMBERS;
  let cannotAdd: string | null = null;
  if (target === null) cannotAdd = t("plan.add_workout_first");
  else if (groupFull) cannotAdd = t("plan.limit_members_max", { count: MAX_GROUP_MEMBERS });

  // The note and the error are in what is open over the week.
  const layered = isShown(layer, doc);
  const addWorkout = useAddWorkout();
  return (
    <Page
      title={doc.name}
      subtitle={subtitle}
      notice={notice}
      back={
        <Link to="/plans" className={buttonClass("secondary", "small")}>
          {t("plan.all_plans")}
        </Link>
      }
      tools={<StartWorkout />}
    >
      {!layered && <MutationError />}
      <div className="week-grid">
        <LibraryPanel
          heading={t("plan.results")}
          search={search}
          targetName={group ? t("plan.the_group") : (target?.name ?? null)}
          disabledReason={cannotAdd}
          onAdd={(exercise) => {
            if (group) {
              const groupId = group.id;
              void change((now) => {
                const at = findItem(now, groupId);
                return at?.item.type === "group" ? [addMember(at.item, exercise.slug)] : [];
              });
              return;
            }
            if (!target) return;
            const workoutId = target.id;
            const itemId = newId();
            void change((now) => addExerciseToWorkout(now, workoutId, exercise.slug, itemId));
            select(itemId);
          }}
        />
        {workouts.length === 0 ? (
          <p className="week-grid__empty">{t("plan.no_workouts")}</p>
        ) : (
          <WeekColumns
            root={root}
            selectedItemId={selectedId}
            moves={moves}
            lineOf={lineOf}
            onSelect={select}
            onGoTo={goTo}
            onRemove={actions.remove}
            onSettings={(workoutId) => setLayer({ kind: "workout", workoutId })}
            onAddTo={(workoutId) => {
              select(null);
              setAddingTo(workoutId);
              search.current?.focus();
            }}
          />
        )}
        <ItemColumn place={place} actions={actions} />
      </div>
      <div className="week-foot">
        <Button
          size="small"
          onClick={() => {
            const id = addWorkout();
            setAddingTo(id);
            focusSoon(() => column(id)?.querySelector("button") ?? null);
          }}
        >
          {t("plan.add_workout")}
        </Button>
        <Button
          size="small"
          onClick={() => setLayer({ kind: "plan" })}
        >
          {t("plan.settings")}
        </Button>
        <Link
          to="/plan/$planId/history"
          params={{ planId: plan.id }}
          className={buttonClass("secondary", "small")}
        >
          {t("plan.history")}
        </Link>
      </div>
      <MuscleFooter setsByMuscle={plan.prediction.sets_by_muscle} />
      <PlanLayers
        layer={layer}
        onClose={() => setLayer(null)}
        onAdd={() => {}}
        onRemoveWorkout={(workoutId, name) => {
          setLayer(null);
          withUndo(() => [removeEntity(workoutId)], t("plan.removed", { name }), workoutId);
        }}
      />
      {!layered && <PlanNote onUndone={goTo} />}
    </Page>
  );
}
