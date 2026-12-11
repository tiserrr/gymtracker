// Editing one plan item (spec §9.2, mockup "Plan editor"): the quick controls at the top (sets,
// most reps, rest, warm-up), then every set, the progression rule, seconds per rep, cues and
// what it protects. On the phone it opens over the editor; on desktop the Inspector shows the
// same parts.
//
// Every change is an intent on the plan as it is at that moment (`(doc) => ops`), so a change
// can be applied again to a fresher plan after a 409 (see usePlanMutation).
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { fromDisplay, toDisplay } from "../../lib/units";
import { formatRest, itemName, minutes, weightInput } from "./format";
import {
  addSet,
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
  MIN_GROUP_MEMBERS,
  move,
  type PlanDocument,
  type PlanItem,
  type PlanOp,
  removeEntity,
  type SetPrescription,
  toggleWarmup,
  update,
  updateSet,
} from "./ops";
import { usePlan } from "./planContext";
import { NumberField, SetRows, TargetFields } from "./SetRows";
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

/** A row with a value and − / + buttons (mockup `.op` on the phone, `.fld` on desktop). */
export function Adjuster({
  label,
  value,
  lessLabel,
  moreLabel,
  onLess,
  onMore,
  lessDisabled = false,
  moreDisabled = false,
  reason,
}: {
  label: string;
  value: ReactNode;
  lessLabel: string;
  moreLabel: string;
  onLess: () => void;
  onMore: () => void;
  lessDisabled?: boolean;
  moreDisabled?: boolean;
  /** Why "more" is not possible (a limit), shown under the row. */
  reason?: string;
}) {
  const reasonId = useId();
  return (
    <div className="adjuster">
      <span className="adjuster__label">{label}</span>
      <button
        type="button"
        className="adjuster__button"
        aria-label={lessLabel}
        disabled={lessDisabled}
        onClick={onLess}
      >
        <span aria-hidden="true">{"−"}</span>
      </button>
      <b className="adjuster__value num" aria-live="polite">
        {value}
      </b>
      <button
        type="button"
        className="adjuster__button"
        aria-label={moreLabel}
        aria-describedby={moreDisabled && reason ? reasonId : undefined}
        disabled={moreDisabled}
        onClick={onMore}
      >
        <span aria-hidden="true">{"+"}</span>
      </button>
      {moreDisabled && reason && (
        <p id={reasonId} className="adjuster__reason">
          {reason}
        </p>
      )}
    </div>
  );
}

/** An on/off switch (mockup `.tog`): a button with role="switch". */
export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="switch" onClick={onChange}>
      <span>{label}</span>
      <i aria-hidden="true" />
    </button>
  );
}

function mostReps(sets: SetPrescription[]): number | null {
  const reps = sets.flatMap((s) => (s.target.kind === "reps" ? [s.target.max] : []));
  return reps.length ? Math.max(...reps) : null;
}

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

/** A text area that saves when the user leaves it. */
export function TextArea({
  label,
  value,
  maxLength,
  onCommit,
  rows = 3,
  hint,
}: {
  label: string;
  value: string;
  maxLength: number;
  onCommit: (value: string) => void;
  rows?: number;
  hint?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="text-field">
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <textarea
        id={id}
        className="text-field__input"
        rows={rows}
        maxLength={maxLength}
        aria-describedby={hint ? `${id}-hint` : undefined}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== value) onCommit(draft);
          setDraft(null);
        }}
      />
      {hint && (
        <p id={`${id}-hint`} className="form-field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Everything else about an exercise item: each set, progression, tempo, cues, protects. */
export function ItemFields({ item }: { item: ExerciseItem }) {
  const { t } = useTranslation();
  const { change, units } = usePlan();
  const progression = item.progression ?? { kind: "double", hold_if_pain_at_least: 4 };
  const save = (fields: Record<string, unknown>) => void change(() => [update(item.id, fields)]);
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
              onChange={() => save({ progression: { ...progression, kind } })}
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
            save({
              progression: {
                ...progression,
                increment_kg: v === null ? null : fromDisplay(v, units),
              },
            })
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
                onChange={(target) => void change(() => [update(member.id, { target })])}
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

/** Move up / down inside its section (to the neighbouring section at an edge). */
export function moveIntent(itemId: string, direction: -1 | 1) {
  return (doc: PlanDocument): PlanOp[] => {
    const place = findItem(doc, itemId);
    if (!place) return [];
    const sections = place.workout.sections ?? [];
    const at = sections.indexOf(place.section);
    const items = place.section.items ?? [];
    const target = place.index + direction;
    if (target >= 0 && target < items.length) return [move(itemId, place.section.id, target)];
    const neighbour = sections[at + direction];
    if (!neighbour) return [];
    return [move(itemId, neighbour.id, direction < 0 ? (neighbour.items ?? []).length : 0)];
  };
}

/** The phone's item editor: the whole item over the plan editor, "Done" to go back. */
export function ItemEditor({
  itemId,
  onClose,
  onRemove,
}: {
  itemId: string;
  onClose: () => void;
  /** Remove with an Undo note (see UndoToast). */
  onRemove: (intent: PlanIntent, name: string) => void;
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
        <Button onClick={() => void change(moveIntent(itemId, -1))}>{t("plan.move_up")}</Button>
        <Button onClick={() => void change(moveIntent(itemId, 1))}>{t("plan.move_down")}</Button>
        <Button onClick={() => onRemove(() => [removeEntity(itemId)], itemName(t, item, nameOf))}>
          {t("plan.remove")}
        </Button>
      </div>
      <Button variant="main" block onClick={onClose}>
        {t("plan.done")}
      </Button>
    </Dialog>
  );
}
