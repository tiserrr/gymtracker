// Everything about an exercise that its steppers do not show (spec §7): the warm-up, how the weight
// goes up, every set on its own beside last time's, tempo, cues, notes and what it protects.
//
// Every change is an intent on the plan as it is at that moment (`(doc) => ops`), so a change
// can be applied again to a fresher plan after a 409 (see usePlanMutation).
import { useQuery } from "@tanstack/react-query";
import { type Ref, useId } from "react";
import { useTranslation } from "react-i18next";

import { exerciseProgressQuery, meQuery } from "../../api/queries";
import { Segmented } from "../../components/Segmented";
import { Switch } from "../../components/Switch";
import { fromDisplay, toDisplay } from "../../lib/units";
import { type Increments, incrementFor, warmupWeights } from "../../lib/warmup";
import { formatSet, formatTarget, formatWeight } from "../workout/format";
import { NumberField, TextArea } from "./fields";
import {
  type ExerciseItem,
  findItem,
  isHeavyStep,
  MAX_CUES_LENGTH,
  MAX_ITEM_NOTES_LENGTH,
  MAX_SECONDS_PER_REP,
  toggleWarmup,
  update,
} from "./ops";
import { usePlan } from "./planContext";
import { SetRows } from "./SetRows";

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
    <table className="sets-table">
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
              <td className="sets-table__target">{target(set.weight_kg, formatTarget(t, set.target))}</td>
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
  return <p className="form-field__hint">{text}</p>;
}

/**
 * What is behind "Warm-up, increase, single sets". `eachSet` is that heading, for the figures
 * that send here when the sets differ.
 */
export function ItemDetails({
  item,
  eachSet,
}: {
  item: ExerciseItem;
  eachSet: Ref<HTMLHeadingElement>;
}) {
  const { t } = useTranslation();
  const { change, units, nameOf } = usePlan();
  const progression = item.progression ?? { kind: "double", hold_if_pain_at_least: 4 };
  const id = item.id;
  const save = (fields: Record<string, unknown>) => void change(() => [update(id, fields)]);
  /** Change the progression rule as it is in the plan when the change is sent (not as shown). */
  const saveProgression = (fields: Record<string, unknown>) =>
    void change((doc) => {
      const now = findItem(doc, id)?.item;
      if (now?.type !== "exercise") return [];
      const rule = now.progression ?? { kind: "double", hold_if_pain_at_least: 4 };
      return [update(id, { progression: { ...rule, ...fields } })];
    });
  const startId = useId();
  const warmup = item.warmup;
  const warmOn = !!warmup?.enabled;
  const oneSided = item.sets.some((s) => s.side !== null && s.side !== undefined);

  return (
    <div className="item-fields">
      <div>
        <Switch
          label={t("plan.warmup_switch")}
          checked={warmOn}
          onChange={() => void change((doc) => [toggleWarmup(doc, id, false)])}
        />
        {warmOn && (
          <Switch
            label={t("plan.heavier_warmup")}
            checked={(warmup?.sets ?? []).some(isHeavyStep)}
            onChange={() => void change((doc) => [toggleWarmup(doc, id, true)])}
          />
        )}
      </div>

      <h3 className="item-fields__heading">{t("plan.progression")}</h3>
      <Segmented
        label={t("plan.progression")}
        value={progression.kind}
        onChange={(kind) => saveProgression({ kind })}
        options={[
          { value: "double", label: t("plan.progression_double") },
          { value: "none", label: t("plan.progression_none") },
        ]}
      />
      <ProgressionNote item={item} />
      {progression.kind === "double" && (
        <NumberField
          label={t("plan.increment_in", { units })}
          value={
            progression.increment_kg ? toDisplay(String(progression.increment_kg), units) : null
          }
          min={0.1}
          max={units === "kg" ? 50 : 110}
          optional
          decimals
          onCommit={(v) =>
            saveProgression({ increment_kg: v === null ? null : fromDisplay(v, units) })
          }
        />
      )}
      {progression.kind === "double" && (
        <p className="form-field__hint">{t("plan.increment_hint")}</p>
      )}

      <h3 ref={eachSet} tabIndex={-1} className="item-fields__heading">
        {t("plan.each_set")}
      </h3>
      <SetsTable item={item} name={nameOf(item.exercise)} />
      <SetRows item={item} />

      <NumberField
        label={t("plan.seconds_per_rep")}
        value={item.seconds_per_rep ?? null}
        min={0.5}
        max={MAX_SECONDS_PER_REP}
        optional
        decimals
        onCommit={(v) => save({ seconds_per_rep: v })}
      />
      {oneSided && (
        <div className="num-field">
          <label htmlFor={startId} className="num-field__label">
            {t("plan.start_side")}
          </label>
          <select
            id={startId}
            className="num-field__input"
            value={item.start_side ?? ""}
            onChange={(event) => save({ start_side: event.target.value || null })}
          >
            <option value="">{t("plan.start_side_any")}</option>
            <option value="right">{t("plan.side_right")}</option>
            <option value="left">{t("plan.side_left")}</option>
          </select>
        </div>
      )}
      <TextArea
        label={t("plan.cues")}
        value={item.cues ?? ""}
        maxLength={MAX_CUES_LENGTH}
        onCommit={(cues) => save({ cues })}
      />
      <TextArea
        label={t("plan.notes_item")}
        value={item.notes ?? ""}
        maxLength={MAX_ITEM_NOTES_LENGTH}
        onCommit={(notes) => save({ notes })}
      />
      <TextArea
        label={t("plan.protects")}
        hint={t("plan.protects_hint")}
        rows={1}
        value={(item.protects ?? []).join(", ")}
        maxLength={MAX_CUES_LENGTH}
        onCommit={(text) =>
          save({
            protects: text
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          })
        }
      />
    </div>
  );
}
