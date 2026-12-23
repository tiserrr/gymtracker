// Editing one plan item (spec §9.2, mockup "Plan editor"): the quick controls at the top (sets,
// most reps, rest, warm-up), then every set, the progression rule, seconds per rep, cues and
// what it protects. On the phone it opens over the editor; on desktop the Inspector shows the
// same parts, "Copy to…" included.
//
// Every change is an intent on the plan as it is at that moment (`(doc) => ops`), so a change
// can be applied again to a fresher plan after a 409 (see usePlanMutation).
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Menu } from "../../components/Menu";
import { fromDisplay, toDisplay } from "../../lib/units";
import { formatRest, itemName, minutes, weightInput } from "./format";
import {
  addSet,
  copyItem,
  editTarget,
  type ExerciseItem,
  findItem,
  type GroupItem,
  isHeavyStep,
  MAX_CUES_LENGTH,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_ROUNDS,
  MAX_REPS,
  MAX_REST_S,
  MAX_SECONDS_PER_REP,
  MAX_ITEM_NOTES_LENGTH,
  MIN_GROUP_MEMBERS,
  mostReps,
  moveItem,
  newId,
  type PlanDocument,
  type PlanItem,
  type PlanOp,
  removeEntity,
  toggleWarmup,
  update,
  updateSet,
} from "./ops";
import { usePlan } from "./planContext";
import { Adjuster, NumberField, Switch, TextArea } from "./fields";
import { SetRows, TargetFields } from "./SetRows";
import type { PlanIntent } from "./usePlanMutation";

const REST_STEP_S = 15;

/** Ops for the item as it is in `doc` now; none if it has gone meanwhile. */
function onItem<T extends PlanItem["type"]>(
  doc: PlanDocument,
  id: string,
  type: T,
  ops: (item: Extract<PlanItem, { type: T }>) => PlanOp[],
): PlanOp[] {
  const item = findItem(doc, id)?.item;
  return item?.type === type ? ops(item as Extract<PlanItem, { type: T }>) : [];
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Sets, most reps, rest and the warm-up switches of an exercise item. */
export function QuickControls({ item }: { item: ExerciseItem }) {
  const { t } = useTranslation();
  const { change } = usePlan();
  const id = item.id;
  const rest = item.sets[0]?.rest_s ?? 60;
  const reps = mostReps(item.sets);
  const warmup = item.warmup;
  const warmOn = !!warmup?.enabled;
  const heavy = warmOn && (warmup?.sets ?? []).some(isHeavyStep);

  const restBy = (delta: number) =>
    change((doc) =>
      onItem(doc, id, "exercise", (it) =>
        it.sets.map((s) =>
          updateSet(s.id, { rest_s: clamp((s.rest_s ?? 60) + delta, 0, MAX_REST_S) }),
        ),
      ),
    );
  const repsBy = (delta: number) =>
    change((doc) =>
      onItem(doc, id, "exercise", (it) =>
        it.sets.flatMap((s) => {
          if (s.target.kind !== "reps") return [];
          const max = clamp(s.target.max + delta, 1, MAX_REPS);
          return [updateSet(s.id, { target: { ...s.target, max, min: Math.min(s.target.min, max) } })];
        }),
      ),
    );

  return (
    <div className="quick">
      <Adjuster
        label={t("plan.sets")}
        value={item.sets.length}
        lessLabel={t("plan.fewer_sets")}
        moreLabel={t("plan.more_sets")}
        lessDisabled={item.sets.length <= 1}
        onLess={() =>
          void change((doc) =>
            onItem(doc, id, "exercise", (it) =>
              it.sets.length > 1 ? [removeEntity(it.sets.at(-1)!.id)] : [],
            ),
          )
        }
        onMore={() => void change((doc) => [addSet(doc, id)])}
      />
      {reps !== null && (
        <Adjuster
          label={t("plan.most_reps")}
          value={reps}
          lessLabel={t("plan.fewer_reps")}
          moreLabel={t("plan.more_reps")}
          lessDisabled={reps <= 1}
          moreDisabled={reps >= MAX_REPS}
          onLess={() => void repsBy(-1)}
          onMore={() => void repsBy(1)}
        />
      )}
      <Adjuster
        label={t("plan.rest")}
        value={formatRest(rest)}
        lessLabel={t("plan.less_rest")}
        moreLabel={t("plan.more_rest")}
        lessDisabled={rest <= 0}
        moreDisabled={rest >= MAX_REST_S}
        reason={t("plan.limit_rest")}
        onLess={() => void restBy(-REST_STEP_S)}
        onMore={() => void restBy(REST_STEP_S)}
      />
      <Switch
        label={t("plan.warmup_switch")}
        checked={warmOn}
        onChange={() => void change((doc) => [toggleWarmup(doc, id, false)])}
      />
      {warmOn && (
        <Switch
          label={t("plan.heavier_warmup")}
          checked={heavy}
          onChange={() => void change((doc) => [toggleWarmup(doc, id, true)])}
        />
      )}
    </div>
  );
}

/** Everything else about an exercise item: each set, progression, tempo, cues, protects. */
export function ItemFields({ item }: { item: ExerciseItem }) {
  const { t } = useTranslation();
  const { change, units } = usePlan();
  const progression = item.progression ?? { kind: "double", hold_if_pain_at_least: 4 };
  const id = item.id;
  const save = (fields: Record<string, unknown>) => void change(() => [update(id, fields)]);
  /** Change the progression rule as it is in the plan when the change is sent (not as shown). */
  const saveProgression = (fields: Record<string, unknown>) =>
    void change((doc) =>
      onItem(doc, id, "exercise", (it) => [
        update(id, {
          progression: {
            ...(it.progression ?? { kind: "double", hold_if_pain_at_least: 4 }),
            ...fields,
          },
        }),
      ]),
    );
  const startId = useId();
  const oneSided = item.sets.some((s) => s.side !== null && s.side !== undefined);

  return (
    <div className="item-fields">
      <h3 className="item-fields__heading">{t("plan.each_set")}</h3>
      <SetRows item={item} />

      <h3 className="item-fields__heading">{t("plan.progression")}</h3>
      <fieldset className="segmented">
        <legend className="visually-hidden">{t("plan.progression")}</legend>
        {(["double", "none"] as const).map((kind) => (
          <label key={kind}>
            <input
              type="radio"
              name={`progression-${item.id}`}
              checked={progression.kind === kind}
              onChange={() => saveProgression({ kind })}
            />
            {t(kind === "double" ? "plan.progression_double" : "plan.progression_none")}
          </label>
        ))}
      </fieldset>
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
      <p className="form-field__hint">{t("plan.increment_hint")}</p>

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

/** A superset or circuit: rounds, rest after each round, and its members. */
export function GroupFields({ item }: { item: GroupItem }) {
  const { t } = useTranslation();
  const { change, units, nameOf } = usePlan();
  const id = item.id;
  const roundsBy = (delta: number) =>
    change((doc) =>
      onItem(doc, id, "group", (g) => [
        update(id, { rounds: clamp(g.rounds + delta, 1, MAX_GROUP_ROUNDS) }),
      ]),
    );
  const restBy = (delta: number) =>
    change((doc) =>
      onItem(doc, id, "group", (g) => [
        update(id, { rest_after_round_s: clamp(g.rest_after_round_s + delta, 0, MAX_REST_S) }),
      ]),
    );
  const canRemove = item.members.length > MIN_GROUP_MEMBERS;
  return (
    <div className="item-fields">
      <fieldset className="segmented">
        <legend className="visually-hidden">{t("plan.group_kind")}</legend>
        {(["superset", "circuit"] as const).map((kind) => (
          <label key={kind}>
            <input
              type="radio"
              name={`kind-${id}`}
              checked={item.kind === kind}
              onChange={() => void change(() => [update(id, { kind })])}
            />
            {t(kind === "superset" ? "today.superset" : "today.circuit")}
          </label>
        ))}
      </fieldset>
      <Adjuster
        label={t("plan.rounds")}
        value={item.rounds}
        lessLabel={t("plan.fewer_rounds")}
        moreLabel={t("plan.more_rounds")}
        lessDisabled={item.rounds <= 1}
        moreDisabled={item.rounds >= MAX_GROUP_ROUNDS}
        reason={t("plan.limit_rounds", { count: MAX_GROUP_ROUNDS })}
        onLess={() => void roundsBy(-1)}
        onMore={() => void roundsBy(1)}
      />
      <Adjuster
        label={t("plan.rest_after_round")}
        value={formatRest(item.rest_after_round_s)}
        lessLabel={t("plan.less_rest")}
        moreLabel={t("plan.more_rest")}
        lessDisabled={item.rest_after_round_s <= 0}
        moreDisabled={item.rest_after_round_s >= MAX_REST_S}
        reason={t("plan.limit_rest")}
        onLess={() => void restBy(-REST_STEP_S)}
        onMore={() => void restBy(REST_STEP_S)}
      />
      <h3 className="item-fields__heading">{t("plan.members")}</h3>
      <ol className="set-rows">
        {item.members.map((member) => (
          <li key={member.id} className="set-row">
            <fieldset className="set-row__fields">
              <legend className="set-row__title">{nameOf(member.exercise)}</legend>
              <TargetFields
                target={member.target}
                onChange={(edit) => void change((doc) => editTarget(doc, member.id, edit))}
              />
              <NumberField
                label={t("plan.weight_in", { units })}
                value={member.weight_kg ? Number(weightInput(member.weight_kg, units)) : null}
                min={0}
                max={units === "kg" ? 1000 : 2200}
                optional
                decimals
                onCommit={(v) =>
                  void change(() => [
                    update(member.id, { weight_kg: v === null ? null : fromDisplay(v, units) }),
                  ])
                }
              />
            </fieldset>
            <button
              type="button"
              className="set-row__remove"
              disabled={!canRemove}
              onClick={() => void change(() => [removeEntity(member.id)])}
            >
              {t("plan.remove_named", { name: nameOf(member.exercise) })}
            </button>
          </li>
        ))}
      </ol>
      <p className="form-field__hint">
        {!canRemove
          ? t("plan.limit_members_min", { count: MIN_GROUP_MEMBERS })
          : item.members.length >= MAX_GROUP_MEMBERS
            ? t("plan.limit_members_max", { count: MAX_GROUP_MEMBERS })
            : t("plan.add_member_hint")}
      </p>
    </div>
  );
}

/** The phone's item editor: the whole item over the plan editor, "Done" to go back. */
/** Copy with an Undo note (see UndoToast): the intent, and the workout copied to. */
export type CopyHandler = (intent: PlanIntent, workout: string) => void;

/**
 * "Copy to…": the plan's workouts; choosing one puts a copy of the item, with everything set on
 * it, at that workout's end. Its own workout is listed too, for a second copy there.
 */
export function CopyToMenu({ itemId, name, onCopy }: { itemId: string; name: string; onCopy: CopyHandler }) {
  const { t } = useTranslation();
  const { plan } = usePlan();
  const workouts = plan.document.workouts ?? [];
  return (
    <Menu
      label={t("plan.copy_to_label", { name })}
      trigger={t("plan.copy_to")}
      above
      items={workouts.map((workout) => ({
        label: workout.name,
        onSelect: () => {
          // Chosen once, so a retry after a 409 makes the same copy rather than a second one.
          const copyId = newId();
          onCopy((doc) => copyItem(doc, itemId, { workoutId: workout.id }, copyId), workout.name);
        },
      }))}
    />
  );
}

export function ItemEditor({
  itemId,
  onClose,
  onRemove,
  onCopy,
}: {
  itemId: string;
  onClose: () => void;
  /** Remove with an Undo note (see UndoToast). */
  onRemove: (intent: PlanIntent, name: string) => void;
  onCopy: CopyHandler;
}) {
  const { t } = useTranslation();
  const { plan, change, nameOf } = usePlan();
  const heading = useId();
  const place = findItem(plan.document, itemId);
  if (!place) return null;
  const { item, workout } = place;
  const min = minutes(plan.prediction.workouts[workout.id]?.by_item[item.id]);

  return (
    <Dialog full labelledBy={heading} onClose={onClose} className="item-editor">
      <div className="item-editor__head">
        <h2 id={heading} className="item-editor__title">
          {itemName(t, item, nameOf)}
        </h2>
        {min !== null && (
          <span className="num mute">{t("figures.minutes", { count: min })}</span>
        )}
      </div>
      <div className="edit">
        {item.type === "exercise" ? <QuickControls item={item} /> : <GroupFields item={item} />}
      </div>
      {item.type === "exercise" && <ItemFields item={item} />}
      <div className="item-editor__actions">
        <Button onClick={() => void change((doc) => moveItem(doc, itemId, -1))}>{t("plan.move_up")}</Button>
        <Button onClick={() => void change((doc) => moveItem(doc, itemId, 1))}>{t("plan.move_down")}</Button>
        <CopyToMenu itemId={itemId} name={itemName(t, item, nameOf)} onCopy={onCopy} />
        <Button onClick={() => onRemove(() => [removeEntity(itemId)], itemName(t, item, nameOf))}>
          {t("plan.remove")}
        </Button>
      </div>
      <Button variant="primary" block onClick={onClose}>
        {t("plan.done")}
      </Button>
    </Dialog>
  );
}
