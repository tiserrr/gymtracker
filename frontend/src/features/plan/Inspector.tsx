// The details panel on the right of the plan workspace (mockup desktop-workspace.html, Plan):
// the selected exercise's sets, rest and warm-up with − / + controls, a table of last time
// against the target, and the progression rule in words. A group, a workout or the plan's own
// settings show their fields here too.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { exerciseProgressQuery, meQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { type Increments, incrementFor, warmupWeights } from "../../lib/warmup";
import { formatTarget, formatSet, formatWeight } from "../workout/format";
import { itemName, minutes, muscleName, weekdayName } from "./format";
import {
  type ExerciseItem,
  findItem,
  type PlanDocument,
  moveItem,
  newId,
  pairAsSuperset,
  removeEntity,
} from "./ops";
import { type CopyHandler, CopyToMenu, GroupFields, ItemFields, QuickControls } from "./ItemEditor";
import { PlanSettings, WorkoutSettings } from "./PlanSettings";
import { usePlan } from "./planContext";
import type { PlanIntent } from "./usePlanMutation";

export type Selection =
  | { kind: "item"; id: string }
  | { kind: "workout"; id: string }
  | { kind: "plan" }
  | null;

interface InspectorProps {
  selection: Selection;
  onRemove: (intent: PlanIntent, name: string) => void;
  onCopy: CopyHandler;
}

/** Last session's working sets, in order (none when the exercise was never trained). */
function useLastTime(slug: string) {
  const progress = useQuery({ ...exerciseProgressQuery(slug), retry: false });
  const sessions = progress.data?.sessions ?? [];
  const last = sessions.reduce<(typeof sessions)[number] | null>(
    (latest, s) => (latest === null || s.date > latest.date ? s : latest),
    null,
  );
  return last ? [...last.sets].sort((a, b) => a.set_index - b.set_index) : [];
}

function SetsTable({ item, name }: { item: ExerciseItem; name: string }) {
  const { t, i18n } = useTranslation();
  const { units, exerciseOf } = usePlan();
  const { data: me } = useQuery(meQuery);
  const last = useLastTime(item.exercise);
  const steps = item.warmup?.enabled ? (item.warmup.sets ?? []) : [];
  // The weights the workout will show: by the server's rule, from the first working set's weight
  // and the user's step for this equipment (lib/warmup).
  // Like the server (_first_weight in workouts/prepare.py): the first set with a weight above 0.
  const firstKg = item.sets.find((s) => s.weight_kg && Number(s.weight_kg) > 0)?.weight_kg;
  const increments = me?.settings.increments as Increments | undefined;
  const equipment = exerciseOf(item.exercise)?.equipment;
  const stepKg = increments && equipment ? incrementFor(equipment, increments) : null;
  const scalable = !!firstKg && Number(firstKg) > 0 && stepKg !== null;
  /** One warm-up step's weight: undefined without a weight to scale, null when it is dropped. */
  const warmupKg = (step: { percent: number; reps: number }) =>
    scalable ? (warmupWeights([step], String(firstKg), stepKg)[0]?.kg ?? null) : undefined;
  const target = (kg: string | null | undefined, what: string) =>
    kg && Number(kg) > 0
      ? t("figures.weight_reps", { weight: formatWeight(kg, units, i18n.language), reps: what })
      : what;
  return (
    <table className="inspector__table">
      <caption className="visually-hidden">{t("plan.sets_caption", { name })}</caption>
      <thead>
        <tr>
          <th scope="col">{t("workout.col_set")}</th>
          <th scope="col">{t("workout.col_last")}</th>
          <th scope="col">{t("plan.col_target")}</th>
        </tr>
      </thead>
      <tbody>
        {steps.map((step, i) => {
          const kg = warmupKg(step);
          if (kg === null) return null; // lighter than nothing: the workout leaves it out too
          return (
            <tr key={`w${i}`}>
              <th scope="row">{t("plan.warmup_row", { percent: step.percent })}</th>
              <td className="mute">{"–"}</td>
              <td>
                {kg
                  ? t("figures.weight_reps", {
                      weight: formatWeight(kg, units, i18n.language),
                      reps: step.reps,
                    })
                  : t("plan.warmup_step", { percent: step.percent, reps: step.reps })}
              </td>
            </tr>
          );
        })}
        {item.sets.map((set, i) => {
          const done = last[i];
          return (
            <tr key={set.id}>
              <th scope="row">{t("plan.set_n", { n: i + 1 })}</th>
              <td className="mute">
                {done
                  ? formatSet(
                      t,
                      {
                        kg: done.weight_kg,
                        reps: done.reps,
                        duration_s: done.duration_s,
                        distance_m: done.distance_m,
                      },
                      units,
                      i18n.language,
                    )
                  : t("workout.none")}
              </td>
              <td className="inspector__target">{target(set.weight_kg, formatTarget(t, set.target))}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ProgressionNote({ item }: { item: ExerciseItem }) {
  const { t, i18n } = useTranslation();
  const { units } = usePlan();
  const rule = item.progression;
  const top = Math.max(
    0,
    ...item.sets.flatMap((s) => (s.target.kind === "reps" ? [s.target.max] : [])),
  );
  let text: string;
  if (rule?.kind === "none") text = t("plan.rule_none");
  else if (top === 0) text = t("plan.rule_not_reps");
  else if (rule?.increment_kg)
    text = t("plan.rule_double", {
      reps: top,
      amount: formatWeight(String(rule.increment_kg), units, i18n.language),
    });
  else text = t("plan.rule_double_default", { reps: top });
  return (
    <div>
      <h3 className="inspector__subtitle">{t("plan.when_add_weight")}</h3>
      <p className="inspector__note">{text}</p>
    </div>
  );
}

function ItemInspector({
  itemId,
  onRemove,
  onCopy,
}: {
  itemId: string;
  onRemove: InspectorProps["onRemove"];
  onCopy: CopyHandler;
}) {
  const { t, i18n } = useTranslation();
  const { plan, change, nameOf, exerciseOf } = usePlan();
  const place = findItem(plan.document, itemId);
  if (!place) return <EmptyInspector />;
  const { item, workout, section, index } = place;
  const min = minutes(plan.prediction.workouts[workout.id]?.by_item[item.id]);
  const name = itemName(t, item, nameOf);
  const muscle = item.type === "exercise" ? exerciseOf(item.exercise)?.primary_muscles[0] : undefined;
  const day =
    workout.weekday === null || workout.weekday === undefined
      ? workout.name
      : weekdayName(workout.weekday, i18n.language);
  const next = (section.items ?? [])[index + 1];
  const where = [day, muscle && muscleName(muscle).toLowerCase(), min !== null && t("plan.about_min_inline", { count: min })]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      <div>
        <h2 className="inspector__title">{name}</h2>
        <p className="mute">{where}</p>
      </div>
      {item.type === "exercise" ? (
        <>
          <QuickControls item={item} />
          <SetsTable item={item} name={name} />
          <ProgressionNote item={item} />
          <details className="inspector__more">
            <summary>{t("plan.all_settings")}</summary>
            <ItemFields item={item} />
            {item.type === "exercise" && next?.type === "exercise" && (
              <Button onClick={() => void change((doc) => pairAsSuperset(doc, item.id, { group: newId(), members: [newId(), newId()] }))}>
                {t("plan.pair_superset", { name: nameOf(next.exercise) })}
              </Button>
            )}
          </details>
        </>
      ) : (
        <GroupFields item={item} />
      )}
      <div className="inspector__actions">
        <Button onClick={() => void change((doc) => moveItem(doc, item.id, -1))}>{t("plan.move_up")}</Button>
        <Button onClick={() => void change((doc) => moveItem(doc, item.id, 1))}>{t("plan.move_down")}</Button>
        <CopyToMenu itemId={item.id} name={name} onCopy={onCopy} />
        <Button onClick={() => onRemove(() => [removeEntity(item.id)], name)}>{t("plan.remove")}</Button>
      </div>
    </>
  );
}

function EmptyInspector() {
  const { t } = useTranslation();
  return <p className="mute">{t("plan.inspector_empty")}</p>;
}

function workoutOf(doc: PlanDocument, id: string) {
  return (doc.workouts ?? []).find((w) => w.id === id);
}

export function Inspector({ selection, onRemove, onCopy }: InspectorProps) {
  const { t } = useTranslation();
  const { plan } = usePlan();
  const workout = selection?.kind === "workout" ? workoutOf(plan.document, selection.id) : undefined;
  return (
    <aside className="inspector" aria-label={t("plan.details")}>
      {selection?.kind === "plan" && <PlanSettings />}
      {selection?.kind === "item" && <ItemInspector itemId={selection.id} onRemove={onRemove} onCopy={onCopy} />}
      {workout && (
        <>
          <h2 className="inspector__title">{workout.name}</h2>
          <WorkoutSettings
            workout={workout}
            onRemove={() => onRemove(() => [removeEntity(workout.id)], workout.name)}
          />
        </>
      )}
      {(selection === null || (selection.kind === "workout" && !workout)) && <EmptyInspector />}
    </aside>
  );
}
