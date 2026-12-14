// Every planned set of an exercise, one row each: target type and range, weight, rest and side
// (spec §9.2). Each field saves on its own when the user leaves it, as one `update` op.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { fromDisplay } from "../../lib/units";
import { weightInput } from "./format";
import {
  editTarget,
  type ExerciseItem,
  MAX_REPS,
  MAX_REST_S,
  removeEntity,
  type SetPrescription,
  type Target,
  type TargetEdit,
  updateSet,
} from "./ops";
import { NumberField } from "./fields";
import { usePlan } from "./planContext";

const TARGET_DEFAULTS: Record<Target["kind"], Target> = {
  reps: { kind: "reps", min: 8, max: 12 },
  time: { kind: "time", min_s: 30, max_s: 45 },
  distance: { kind: "distance", meters: 250, estimated_s: null },
  intervals: { kind: "intervals", rounds: 6, work_s: 20, easy_s: 40 },
};

/**
 * The fields of one target. `onChange` gets only what was edited (see editTarget), so the save
 * merges it into the target as it is when sent, not as it was shown.
 */
export function TargetFields({
  target,
  onChange,
}: {
  target: Target;
  onChange: (edit: TargetEdit) => void;
}) {
  const { t } = useTranslation();
  const typeId = useId();
  const set = (fields: Record<string, number | null>) => onChange({ kind: target.kind, fields });
  return (
    <>
      <div className="num-field">
        <label htmlFor={typeId} className="num-field__label">
          {t("plan.target_type")}
        </label>
        <select
          id={typeId}
          className="num-field__input"
          value={target.kind}
          onChange={(event) => {
            const kind = event.target.value as Target["kind"];
            onChange({ kind, fields: { ...TARGET_DEFAULTS[kind] } });
          }}
        >
          <option value="reps">{t("plan.target_reps")}</option>
          <option value="time">{t("plan.target_time")}</option>
          <option value="distance">{t("plan.target_distance")}</option>
          <option value="intervals">{t("plan.target_intervals")}</option>
        </select>
      </div>
      {target.kind === "reps" && (
        <>
          <NumberField
            label={t("plan.fewest_reps")}
            value={target.min}
            min={1}
            max={target.max}
            onCommit={(v) => set({ min: v })}
          />
          <NumberField
            label={t("plan.most_reps")}
            value={target.max}
            min={target.min}
            max={MAX_REPS}
            onCommit={(v) => set({ max: v })}
          />
        </>
      )}
      {target.kind === "time" && (
        <>
          <NumberField
            label={t("plan.shortest_s")}
            value={target.min_s}
            min={1}
            max={target.max_s}
            onCommit={(v) => set({ min_s: v })}
          />
          <NumberField
            label={t("plan.longest_s")}
            value={target.max_s}
            min={target.min_s}
            max={7200}
            onCommit={(v) => set({ max_s: v })}
          />
        </>
      )}
      {target.kind === "distance" && (
        <NumberField
          label={t("plan.metres")}
          value={target.meters}
          min={1}
          max={100_000}
          onCommit={(v) => set({ meters: v })}
        />
      )}
      {target.kind === "intervals" && (
        <>
          <NumberField
            label={t("plan.rounds")}
            value={target.rounds}
            min={1}
            max={100}
            onCommit={(v) => set({ rounds: v })}
          />
          <NumberField
            label={t("plan.work_s")}
            value={target.work_s}
            min={1}
            max={3600}
            onCommit={(v) => set({ work_s: v })}
          />
          <NumberField
            label={t("plan.easy_s")}
            value={target.easy_s}
            min={0}
            max={3600}
            onCommit={(v) => set({ easy_s: v })}
          />
        </>
      )}
    </>
  );
}

function SetRow({ set, number, canRemove }: { set: SetPrescription; number: number; canRemove: boolean }) {
  const { t } = useTranslation();
  const { change, units } = usePlan();
  const sideId = useId();
  const save = (fields: Partial<Omit<SetPrescription, "id">>) =>
    void change(() => [updateSet(set.id, fields)]);
  const weighted = set.target.kind === "reps" || set.target.kind === "time";
  return (
    <li className="set-row">
      <fieldset className="set-row__fields">
        <legend className="set-row__title">{t("plan.set_n", { n: number })}</legend>
        <TargetFields
          target={set.target}
          onChange={(edit) => void change((doc) => editTarget(doc, set.id, edit))}
        />
        {weighted && (
          <NumberField
            label={t("plan.weight_in", { units })}
            value={set.weight_kg ? Number(weightInput(set.weight_kg, units)) : null}
            min={0}
            max={units === "kg" ? 1000 : 2200}
            optional
            decimals
            onCommit={(v) => save({ weight_kg: v === null ? null : fromDisplay(v, units) })}
          />
        )}
        <NumberField
          label={t("plan.rest_s")}
          value={set.rest_s ?? 60}
          min={0}
          max={MAX_REST_S}
          onCommit={(v) => save({ rest_s: v ?? 0 })}
        />
        <div className="num-field">
          <label htmlFor={sideId} className="num-field__label">
            {t("plan.side")}
          </label>
          <select
            id={sideId}
            className="num-field__input"
            value={set.side ?? ""}
            onChange={(event) =>
              save({ side: (event.target.value || null) as SetPrescription["side"] })
            }
          >
            <option value="">{t("plan.side_both")}</option>
            <option value="each">{t("plan.side_each")}</option>
            <option value="right">{t("plan.side_right")}</option>
            <option value="left">{t("plan.side_left")}</option>
          </select>
        </div>
      </fieldset>
      <button
        type="button"
        className="set-row__remove"
        disabled={!canRemove}
        onClick={() => void change(() => [removeEntity(set.id)])}
      >
        {t("plan.remove_set_n", { n: number })}
      </button>
    </li>
  );
}

export function SetRows({ item }: { item: ExerciseItem }) {
  return (
    <ol className="set-rows">
      {item.sets.map((set, i) => (
        <SetRow key={set.id} set={set} number={i + 1} canRemove={item.sets.length > 1} />
      ))}
    </ol>
  );
}
