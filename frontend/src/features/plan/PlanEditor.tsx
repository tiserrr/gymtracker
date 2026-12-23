// The plan editor on the phone (mockup phone-key-screens.html, "Plan editor"): the workouts as
// tabs, the chosen workout's name and its predicted time in the field, then its sections and
// items on the sheet. Tapping an item opens the item editor; "Add exercise" opens the library.
// One thing at a time: each editor opens over the plan and "Done" comes back.
import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { planQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { roundedMinutes } from "../../lib/time";
import { formatTarget } from "../workout/format";
import { formatRest, itemSummary, minutes } from "./format";
import { ItemEditor } from "./ItemEditor";
import { LibraryPanel } from "./LibraryPanel";
import { addExerciseToWorkout, itemsOf, newId, removeEntity, sectionsOf } from "./ops";
import { PlanSettings, WorkoutSettings } from "./PlanSettings";
import { useAddWorkout, usePlan } from "./planContext";
import { useRemoveWithUndo } from "./UndoToast";

/** A failed save, with a way to get the latest plan. */
export function MutationError({ error, onDismiss }: { error: string | null; onDismiss: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { plan } = usePlan();
  if (!error) return null;
  return (
    <div className="plan-error" role="alert">
      <p>{error}</p>
      <Button
        variant="secondary"
        onClick={() => {
          onDismiss();
          void client.invalidateQueries({ queryKey: planQuery(plan.id).queryKey });
        }}
      >
        {t("plan.reload")}
      </Button>
    </div>
  );
}

type Layer =
  | { kind: "item"; id: string }
  | { kind: "library" }
  | { kind: "plan" }
  | { kind: "workout" }
  | null;

export function PlanEditor({ error, onDismissError }: { error: string | null; onDismissError: () => void }) {
  const { t, i18n } = useTranslation();
  const { plan, change, undo, nameOf, units } = usePlan();
  const doc = plan.document;
  const workouts = doc.workouts ?? [];
  // The plan list opens the week at one day.
  const { day } = useSearch({ strict: false }) as { day?: string };
  const [tab, setTab] = useState<string | null>(day ?? workouts[0]?.id ?? null);
  const [layer, setLayer] = useState<Layer>(null);
  const { remove, copy, toast } = useRemoveWithUndo(change, undo);
  const ids = useId();
  const workout = workouts.find((w) => w.id === tab) ?? workouts[0] ?? null;
  const total = workout ? plan.prediction.workouts[workout.id]?.total_s : undefined;
  const close = () => setLayer(null);
  const layerHeading = `${ids}-layer`;
  const settingsTitle = useRef<HTMLHeadingElement>(null);

  const addWorkout = useAddWorkout();
  const addWorkoutNamed = () => {
    const id = addWorkout();
    setTab(id);
  };

  const onTabKey = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = workouts[(index + step + workouts.length) % workouts.length]!;
    setTab(next.id);
    document.getElementById(`${ids}-tab-${next.id}`)?.focus();
  };

  return (
    <div className="page plan-editor">
      <header className="field on-dusk plan-editor__field">
        <div className="field__top">
          <b>{doc.name}</b>
          <span className="plan-editor__links">
            <Link to="/plan/$planId/history" params={{ planId: plan.id }} className="field__link">
              {t("plan.history")}
            </Link>
            <button type="button" className="field__link plan-editor__link" onClick={() => setLayer({ kind: "plan" })}>
              {t("plan.settings")}
            </button>
          </span>
        </div>
        {workouts.length > 0 && (
          <div className="plan-editor__tabs">
            <div role="tablist" aria-label={t("plan.workouts")} className="plan-editor__tablist">
              {workouts.map((w, i) => (
                <button
                  key={w.id}
                  id={`${ids}-tab-${w.id}`}
                  type="button"
                  role="tab"
                  aria-selected={w.id === workout?.id}
                  aria-controls={`${ids}-panel`}
                  tabIndex={w.id === workout?.id ? 0 : -1}
                  className="plan-editor__tab"
                  onClick={() => setTab(w.id)}
                  onKeyDown={(event) => onTabKey(event, i)}
                >
                  {w.name}
                </button>
              ))}
            </div>
            <button type="button" className="plan-editor__tab plan-editor__add" onClick={addWorkoutNamed}>
              {t("plan.add_workout")}
            </button>
          </div>
        )}
        <div className="plan-editor__heading">
          <h1 className="field__title--small">{workout?.name ?? doc.name}</h1>
          {total !== undefined && (
            <span className="plan-editor__total num">
              {t("plan.about_min", { count: roundedMinutes(total) })}
            </span>
          )}
        </div>
      </header>
      <div className="sheet page__body plan-editor__sheet">
        <MutationError error={error} onDismiss={onDismissError} />
        {!workout ? (
          <EmptyState
            title={t("plan.no_workouts_title")}
            body={t("plan.no_workouts")}
            action={
              <Button variant="primary" onClick={addWorkoutNamed}>
                {t("plan.add_workout")}
              </Button>
            }
          />
        ) : (
          <div
            id={`${ids}-panel`}
            role="tabpanel"
            aria-labelledby={`${ids}-tab-${workout.id}`}
            className="plan-editor__panel"
          >
            {sectionsOf(workout).map((section) => (
              <section key={section.id} aria-label={section.name ?? undefined}>
                {section.name && <h2 className="blk">{section.name}</h2>}
                <ul className="plan-editor__items">
                  {itemsOf(section).map((item) => {
                    const min = minutes(plan.prediction.workouts[workout.id]?.by_item[item.id]);
                    const open = () => setLayer({ kind: "item", id: item.id });
                    if (item.type === "group") {
                      return (
                        <li key={item.id}>
                          <p className="blk">
                            {t("plan.group_line", {
                              kind: t(item.kind === "superset" ? "today.superset" : "today.circuit"),
                              rounds: t("figures.rounds", { count: item.rounds }),
                              rest: formatRest(item.rest_after_round_s),
                            })}
                          </p>
                          <div className="ss">
                            {item.members.map((member, i) => (
                              <button key={member.id} type="button" className="ex" onClick={open}>
                                <i className="grip" aria-hidden="true" />
                                <span>
                                  <b>{nameOf(member.exercise)}</b>
                                  <span className="mute ex__sub">{formatTarget(t, member.target)}</span>
                                </span>
                                <span className="mute num">
                                  {i === 0 && min !== null && t("figures.minutes", { count: min })}
                                </span>
                              </button>
                            ))}
                          </div>
                        </li>
                      );
                    }
                    return (
                      <li key={item.id}>
                        <button type="button" className="ex" onClick={open}>
                          <i className="grip" aria-hidden="true" />
                          <span>
                            <b>{nameOf(item.exercise)}</b>
                            <span className="mute ex__sub">{itemSummary(t, item, units, i18n.language)}</span>
                          </span>
                          <span className="mute num">
                            {min !== null && t("figures.minutes", { count: min })}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            {sectionsOf(workout).every((s) => itemsOf(s).length === 0) && (
              <p className="mute plan-editor__empty">{t("plan.empty_workout_phone")}</p>
            )}
            <div className="plan-editor__actions">
              <Button variant="primary" block onClick={() => setLayer({ kind: "library" })}>
                {t("plan.add_exercise")}
              </Button>
              <Button block onClick={() => setLayer({ kind: "workout" })}>
                {t("plan.workout_settings")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {layer?.kind === "item" && (
        <ItemEditor
          itemId={layer.id}
          onClose={close}
          onRemove={(intent, name) => {
            close();
            void remove(intent, name);
          }}
          onCopy={(intent, workout) => void copy(intent, workout)}
        />
      )}
      {layer?.kind === "library" && workout && (
        <Dialog full labelledBy={layerHeading} onClose={close}>
          <h2 id={layerHeading} className="item-editor__title">
            {t("plan.add_to_workout", { name: workout.name })}
          </h2>
          <LibraryPanel
            targetName={workout.name}
            onAdd={(exercise) => {
              const workoutId = workout.id;
              close();
              const itemId = newId();
              void change((now) => addExerciseToWorkout(now, workoutId, exercise.slug, itemId));
            }}
          />
          <Button block onClick={close}>
            {t("plan.done")}
          </Button>
        </Dialog>
      )}
      {layer?.kind === "plan" && (
        // The focus starts on the heading: on the name field a phone's keyboard would come up.
        <Dialog full labelledBy={layerHeading} initial={settingsTitle} onClose={close}>
          <PlanSettings headingId={layerHeading} headingRef={settingsTitle} />
          <Button variant="primary" block onClick={close}>
            {t("plan.done")}
          </Button>
        </Dialog>
      )}
      {layer?.kind === "workout" && workout && (
        <Dialog full labelledBy={layerHeading} onClose={close}>
          <h2 id={layerHeading} className="item-editor__title">
            {workout.name}
          </h2>
          <WorkoutSettings
            workout={workout}
            onRemove={() => {
              close();
              setTab(null);
              void remove(() => [removeEntity(workout.id)], workout.name);
            }}
          />
          <Button variant="primary" block onClick={close}>
            {t("plan.done")}
          </Button>
        </Dialog>
      )}
      {toast}
    </div>
  );
}
