// The plan's week under 1100 px (spec §7, picture week-phone): every workout one after the other,
// to read. A row opens the exercise's sheet. "Edit" adds two arrows to each row, "Add exercise" and
// "Workout settings" to each day, and what belongs to the whole plan at the end.
import { Link, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, buttonClass } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { Icon } from "../../components/Icon";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { Page } from "../placeholders/Page";
import { capitalised } from "../today/workoutList";
import { joinNames } from "../workout/format";
import { itemWords, memberWords } from "./figures";
import { ItemSheet } from "./ItemEditor";
import { MoveArrows } from "./MoveArrows";
import {
  addExerciseToWorkout,
  itemsOf,
  newId,
  type PlanItem,
  removeEntity,
  sectionsOf,
  type Workout,
} from "./ops";
import { useAddWorkout, usePlan } from "./planContext";
import { type Layer, MutationError, PlanLayers } from "./PlanLayers";
import { useItemActions } from "./useItemActions";
import { useUndoToast } from "./useUndoToast";
import { useWeekWords } from "./useWeekWords";
import { useKeepPlace } from "./useKeepPlace";
import { useOpenItem } from "./useOpenItem";
import { openerOf, useFocusSoon, useMoves } from "./weekFocus";

const PHOTO = 44;

export function PhoneWeek({ error, onDismissError }: { error: string | null; onDismissError: () => void }) {
  const { t } = useTranslation();
  const { plan, change } = usePlan();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];
  const { subtitle, lineOf } = useWeekWords(true);
  const root = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [layer, setLayer] = useState<Layer>(null);
  const keepPlace = useKeepPlace(root);
  const focusSoon = useFocusSoon();
  const { moveBy, markedId, said } = useMoves(root);

  const heading = (workoutId: string) =>
    root.current?.querySelector<HTMLElement>(`[data-day="${CSS.escape(workoutId)}"]`) ?? null;
  const focusItem = (id: string) => focusSoon(() => openerOf(root, id));
  // What came back is an exercise's row, or a whole workout.
  const { withUndo, say, toast } = useUndoToast((id) =>
    focusSoon(() => openerOf(root, id) ?? heading(id)),
  );
  const { place, openItem } = useOpenItem(() => say(t("plan.item_gone")));

  const actions = useItemActions(withUndo, {
    removed: (next, workoutId) => {
      openItem(null);
      focusSoon(() => {
        if (next) return openerOf(root, next);
        const day = heading(workoutId);
        return day?.closest("section")?.querySelector<HTMLElement>("[data-add]") ?? day;
      });
    },
    paired: (id, was) => openItem({ id, was }),
    split: (firstId) => {
      openItem(null);
      focusItem(firstId);
    },
  });

  // The plan list opens the week at one day.
  const { day } = useSearch({ strict: false }) as { day?: string };
  const arrivedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!day || arrivedAt.current === day) return;
    arrivedAt.current = day;
    heading(day)?.scrollIntoView({ block: "start" });
    heading(day)?.focus({ preventScroll: true });
  });

  const addWorkout = useAddWorkout();
  const addWorkoutNamed = () => {
    const id = addWorkout();
    focusSoon(() => heading(id));
  };

  const back = (
    <Link to="/plans" className={buttonClass("secondary", "small")}>
      {t("plan.all_plans")}
    </Link>
  );
  return (
    <Page
      title={doc.name}
      subtitle={subtitle}
      back={back}
      tools={
        workouts.length > 0 && (
          <Button
            size="small"
            onClick={() => {
              keepPlace();
              setEditing(!editing);
            }}
          >
            {t(editing ? "plan.done" : "plan.edit")}
          </Button>
        )
      }
    >
      <div ref={root} className="week">
        <MutationError error={error} onDismiss={onDismissError} />
        <p className="visually-hidden" role="status">
          {said}
        </p>
        {workouts.length === 0 && (
          <EmptyState
            title={t("plan.no_workouts_title")}
            body={t("plan.no_workouts")}
            action={
              <Button variant="primary" onClick={addWorkoutNamed}>
                {t("plan.add_workout")}
              </Button>
            }
          />
        )}
        {workouts.map((workout) => (
          <Day
            key={workout.id}
            workout={workout}
            line={lineOf(workout)}
            editing={editing}
            onAdd={() => setLayer({ kind: "library", workoutId: workout.id })}
            onSettings={() => setLayer({ kind: "workout", workoutId: workout.id })}
          >
            {(item) => (
              <WeekRow
                key={item.id}
                item={item}
                marked={item.id === markedId}
                onOpen={() => openItem({ id: item.id })}
                arrows={editing && <MoveArrows item={item} onMove={moveBy} />}
              />
            )}
          </Day>
        ))}
        {(editing || workouts.length === 0) && (
          <div className="week-foot">
            {workouts.length > 0 && (
              <Button onClick={addWorkoutNamed}>{t("plan.add_workout")}</Button>
            )}
            <Button onClick={() => setLayer({ kind: "plan" })}>{t("plan.settings")}</Button>
            <Link
              to="/plan/$planId/history"
              params={{ planId: plan.id }}
              className={buttonClass("secondary")}
            >
              {t("plan.history")}
            </Link>
          </div>
        )}
      </div>

      {place && (
        <ItemSheet place={place} actions={actions} onClose={() => openItem(null)} />
      )}
      <PlanLayers
        layer={layer}
        onClose={() => setLayer(null)}
        onAdd={(workoutId, exercise) => {
          setLayer(null);
          const itemId = newId();
          void change((now) => addExerciseToWorkout(now, workoutId, exercise.slug, itemId));
          focusItem(itemId);
        }}
        onRemoveWorkout={(workoutId, name) => {
          setLayer(null);
          void withUndo(
            () => [removeEntity(workoutId)],
            t("plan.removed", { name }),
            workoutId,
          );
        }}
      />
      {toast}
    </Page>
  );
}

interface DayProps {
  workout: Workout;
  line: string;
  editing: boolean;
  onAdd: () => void;
  onSettings: () => void;
  children: (item: PlanItem) => ReactNode;
}

/** One workout: its name, when it is and how long, its rows by section. */
function Day({ workout, line, editing, onAdd, onSettings, children }: DayProps) {
  const { t } = useTranslation();
  const id = useId();
  const sections = sectionsOf(workout);
  return (
    <section className="week-day" aria-labelledby={id}>
      <h2 id={id} tabIndex={-1} data-day={workout.id} className="week-day__name">
        {workout.name}
      </h2>
      {line && <p className="week-day__line">{line}</p>}
      {sections.map(
        (section) =>
          itemsOf(section).length > 0 && (
            <div key={section.id} className="week-day__section">
              {section.name && <h3 className="week-day__section-name">{section.name}</h3>}
              {/* Safari drops the list role from a list without bullets, so it is restated. */}
              {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
              <ul className="week-day__rows" role="list">
                {itemsOf(section).map(children)}
              </ul>
            </div>
          ),
      )}
      {sections.every((section) => itemsOf(section).length === 0) && (
        <p className="week-day__empty">{t("today.empty")}</p>
      )}
      {editing && (
        <div className="week-day__tools">
          <Button size="small" data-add onClick={onAdd}>
            {t("plan.add_exercise")}
          </Button>
          <Button size="small" onClick={onSettings}>
            {t("plan.workout_settings")}
          </Button>
        </div>
      )}
    </section>
  );
}

interface WeekRowProps {
  item: PlanItem;
  marked: boolean;
  onOpen: () => void;
  arrows: ReactNode;
}

/** An exercise, or a superset's exercises one under the other as Today lists them. */
function WeekRow({ item, marked, onOpen, arrows }: WeekRowProps) {
  const { t, i18n } = useTranslation();
  const { nameOf, exerciseOf, figures, units } = usePlan();
  const locale = i18n.language;
  let rows: { id: string; slug: string; words: string; together?: string }[];
  if (item.type === "exercise") {
    rows = [
      { id: item.id, slug: item.exercise, words: itemWords(t, item, figures, units, locale) },
    ];
  } else {
    const partners = item.members.slice(1).map((member) => nameOf(member.exercise));
    const names = joinNames(t, partners);
    rows = item.members.map((member, i) => ({
      id: member.id,
      slug: member.exercise,
      words: memberWords(t, item, member, figures, units, locale),
      together:
        i > 0
          ? undefined
          : t(item.kind === "circuit" ? "today.circuit_with" : "today.superset_with", { names }),
    }));
  }
  return (
    <li data-item-id={item.id} className={marked ? "week-row week-row--moved" : "week-row"}>
      <div className="week-row__open">
        {rows.map(({ id, slug, words, together }) => (
          <Row
            key={id}
            leading={
              <Photo
                slug={slug}
                name={nameOf(slug)}
                src={photoSrc(slug, exerciseOf(slug)?.images ?? [])}
                size={PHOTO}
              />
            }
            title={nameOf(slug)}
            detail={
              <>
                {words}
                {together && <span className="week-row__together">{capitalised(together)}</span>}
              </>
            }
            trailing={!arrows && <Icon name="chevron-right" />}
            onClick={onOpen}
          />
        ))}
      </div>
      {arrows}
    </li>
  );
}
