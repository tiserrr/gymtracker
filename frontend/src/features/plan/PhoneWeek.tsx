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
import { MutationError } from "./MutationError";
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
import { isShown, type Layer, PlanLayers } from "./PlanLayers";
import { PlanNote, usePlanNotes } from "./planNotes";
import { useItemActions } from "./useItemActions";
import { useWeekWords } from "./useWeekWords";
import { useKeepPlace } from "./useKeepPlace";
import { useOpenItem } from "./useOpenItem";
import { openerOf, rowOf, useFocusSoon, useMoves } from "./weekFocus";

const PHOTO = 44;

export function PhoneWeek({ notice }: { notice?: ReactNode }) {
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
  // A superset has a button for each of its exercises: the one with the focus keeps it.
  const focusItem = (id: string) =>
    focusSoon(() => {
      const at = document.activeElement;
      return rowOf(root, id)?.contains(at) ? (at as HTMLElement) : openerOf(root, id);
    });
  /** On from a row that is gone. */
  const goOn = (next: string | null, workoutId: string) =>
    focusSoon(() => {
      const row = next && openerOf(root, next);
      const day = heading(workoutId);
      return row || (day?.closest("section")?.querySelector<HTMLElement>("[data-add]") ?? day);
    });
  const { withUndo, say, error, dismissError } = usePlanNotes();
  const { place, openItem } = useOpenItem((next, workoutId) => {
    say(t("plan.item_gone"));
    // A change to it then found nothing to do: the plan on screen is already the new one, so
    // there is nothing to reload.
    if (error === t("plan.changed_elsewhere")) dismissError();
    goOn(next, workoutId);
  });

  const actions = useItemActions({
    removed: (next, workoutId) => {
      openItem(null);
      goOn(next, workoutId);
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

  // The note and the error are in what is open over the week.
  const layered = !!place || isShown(layer, doc);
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
      notice={notice}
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
        {!layered && <MutationError />}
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
        <ItemSheet
          place={place}
          actions={actions}
          onClose={() => {
            openItem(null);
            focusItem(place.item.id);
          }}
        />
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
          withUndo(
            () => [removeEntity(workoutId)],
            t("plan.removed", { name }),
            workoutId,
          );
        }}
      />
      {/* What came back is an exercise's row, or a whole workout. */}
      {!layered && (
        <PlanNote onUndone={(id) => focusSoon(() => openerOf(root, id) ?? heading(id))} />
      )}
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
          // An empty one only where something can be moved into it.
          (itemsOf(section).length > 0 || (editing && section.name)) && (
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
