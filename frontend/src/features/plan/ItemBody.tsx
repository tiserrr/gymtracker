// What is inside the exercise sheet on the phone and the column on the desktop (spec §7): the
// figures, "Warm-up, increase, single sets", and what can be done to the whole exercise. A superset
// has its rounds and rest, then each of its exercises.
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Segmented } from "../../components/Segmented";
import { TextArea } from "./fields";
import { memberWords } from "./figures";
import { rowName } from "./format";
import { ItemDetails } from "./ItemDetails";
import { ItemFigures } from "./ItemFigures";
import {
  editTarget,
  type ExerciseItem,
  type GroupItem,
  type GroupMember,
  MAX_CUES_LENGTH,
  MAX_GROUP_MEMBERS,
  MIN_GROUP_MEMBERS,
  type PlanItem,
  removeEntity,
  supersetPartner,
  update,
  type Workout,
} from "./ops";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";
import { TargetFields } from "./SetRows";
import type { ItemActions } from "./useItemActions";
import { useExerciseFigures, useGroupFigures, useMemberFigures } from "./useItemFigures";

interface BodyProps {
  workout: Workout;
  /** The desktop's column, else the phone's sheet. */
  column: boolean;
  actions: ItemActions;
  /** Choose what to do instead of an exercise: an item's or a member's id. */
  onSwap: (holderId: string) => void;
}

/** A row that opens something under it, in place. */
function Disclosure({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="figure figure--row" aria-expanded={open} onClick={onToggle}>
      <span className="figure__label">{label}</span>
      <Icon name={open ? "chevron-down" : "chevron-right"} />
    </button>
  );
}

/** "Copy to…": the plan's workouts, its own too, for a second copy there. */
function CopyTo({ item, onCopy }: { item: PlanItem; onCopy: ItemActions["copyTo"] }) {
  const { t } = useTranslation();
  const { plan, nameOf } = usePlan();
  return (
    <Menu
      label={t("plan.copy_to_label", { name: rowName(t, item, nameOf) })}
      trigger={t("plan.copy_to")}
      above
      items={(plan.document.workouts ?? []).map((workout) => ({
        label: workout.name,
        onSelect: () => onCopy(item.id, workout),
      }))}
    />
  );
}

export function ExerciseBody({
  item,
  workout,
  column,
  actions,
  onSwap,
  plate,
}: BodyProps & {
  item: ExerciseItem;
  /** "You're at 75 kg. Next plate 80 kg.", under the figures in the column. */
  plate: string | null;
}) {
  const { t } = useTranslation();
  const { plan, nameOf } = usePlan();
  const figures = useExerciseFigures(item);
  const [open, setOpen] = useState(false);
  const eachSet = useRef<HTMLHeadingElement>(null);
  const toEachSet = useRef(false);
  useEffect(() => {
    if (!open || !toEachSet.current) return;
    toEachSet.current = false;
    eachSet.current?.focus();
  });
  const partner = supersetPartner(plan.document, item.id);
  const size = column ? "small" : "regular";

  return (
    <>
      <ItemFigures
        figures={figures}
        column={column}
        onDifferent={() => {
          toEachSet.current = true;
          setOpen(true);
          if (open) eachSet.current?.focus();
        }}
      />
      <Disclosure label={t("plan.more_figures")} open={open} onToggle={() => setOpen(!open)} />
      {open && <ItemDetails item={item} eachSet={eachSet} />}
      {column && plate && <p className="item-plate">{t("plan.sentence", { text: plate })}</p>}
      <div className={column ? "item-actions item-actions--column" : "item-actions"}>
        <Button size={size} onClick={() => onSwap(item.id)}>
          {t(column ? "workout.swap" : "workout.swap_title")}
        </Button>
        <Button variant="danger" size={size} onClick={() => actions.remove(item.id)}>
          {t("plan.remove_from", { workout: workout.name })}
        </Button>
        <CopyTo item={item} onCopy={actions.copyTo} />
        {partner && (
          <div className="superset-offer">
            <Button
              size={size}
              aria-label={t("plan.make_superset_named", { name: nameOf(partner.exercise) })}
              onClick={() => actions.pair(item.id)}
            >
              {t("plan.make_superset")}
            </Button>
            {/* The button's name says it to screen readers. */}
            <p className="form-field__hint" aria-hidden="true">
              {t("plan.superset_partner", { name: nameOf(partner.exercise) })}
            </p>
          </div>
        )}
      </div>
    </>
  );
}

export function SupersetBody({
  item,
  workout,
  column,
  actions,
  onSwap,
  onMemberRemoved,
}: BodyProps & {
  item: GroupItem;
  /** The button goes with its exercise: the focus needs another place. */
  onMemberRemoved: () => void;
}) {
  const { t } = useTranslation();
  const { change } = usePlan();
  const figures = useGroupFigures(item);
  const canRemove = item.members.length > MIN_GROUP_MEMBERS;
  const size = column ? "small" : "regular";
  return (
    <>
      <Segmented
        label={t("plan.group_kind")}
        value={item.kind}
        onChange={(kind) => void change(() => [update(item.id, { kind })])}
        options={[
          { value: "superset", label: t("today.superset") },
          { value: "circuit", label: t("today.circuit") },
        ]}
      />
      <ItemFigures figures={figures} column={column} onDifferent={() => {}} />
      {item.members.map((member) => (
        <Member
          key={member.id}
          group={item}
          member={member}
          column={column}
          canRemove={canRemove}
          onSwap={() => onSwap(member.id)}
          onRemoved={onMemberRemoved}
        />
      ))}
      <p className="form-field__hint">
        {!canRemove
          ? t("plan.limit_members_min", { count: MIN_GROUP_MEMBERS })
          : item.members.length >= MAX_GROUP_MEMBERS
            ? t("plan.limit_members_max", { count: MAX_GROUP_MEMBERS })
            : null}
      </p>
      {column && item.members.length < MAX_GROUP_MEMBERS && (
        <p className="form-field__hint">{t("plan.add_member_hint")}</p>
      )}
      <div className={column ? "item-actions item-actions--column" : "item-actions"}>
        <Button size={size} onClick={() => actions.split(item)}>
          {t(item.kind === "circuit" ? "plan.split_circuit" : "plan.split_superset")}
        </Button>
        <Button variant="danger" size={size} onClick={() => actions.remove(item.id)}>
          {t("plan.remove_from", { workout: workout.name })}
        </Button>
        <CopyTo item={item} onCopy={actions.copyTo} />
      </div>
    </>
  );
}

/** One exercise of a superset: its target and weight for every round, its cues, swap and remove. */
function Member({
  group,
  member,
  column,
  canRemove,
  onSwap,
  onRemoved,
}: {
  group: GroupItem;
  member: GroupMember;
  column: boolean;
  canRemove: boolean;
  onSwap: () => void;
  onRemoved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { change, units, nameOf, exerciseOf, figures: known } = usePlan();
  const figures = useMemberFigures(group, member);
  const { withUndo } = usePlanNotes();
  const id = useId();
  const [open, setOpen] = useState(false);
  const name = nameOf(member.exercise);
  return (
    <div role="group" aria-labelledby={id} className="member">
      <div className="member__head">
        <Photo
          slug={member.exercise}
          name={name}
          src={photoSrc(member.exercise, exerciseOf(member.exercise)?.images ?? [])}
          size={44}
        />
        <div className="member__text">
          <h4 id={id} className="member__name">
            {name}
          </h4>
          <p className="row__detail">{memberWords(t, group, member, known, units, i18n.language)}</p>
        </div>
      </div>
      <ItemFigures figures={figures} column={column} onDifferent={() => setOpen(true)} />
      <Disclosure label={t("plan.target_type")} open={open} onToggle={() => setOpen(!open)} />
      {open && (
        <div className="item-fields">
          <TargetFields
            target={member.target}
            onChange={(edit) => void change((doc) => editTarget(doc, member.id, edit))}
          />
        </div>
      )}
      <TextArea
        label={t("plan.cues")}
        value={member.cues ?? ""}
        maxLength={MAX_CUES_LENGTH}
        rows={2}
        onCommit={(cues) => void change(() => [update(member.id, { cues })])}
      />
      <div className="item-actions">
        <Button size="small" onClick={onSwap} aria-label={t("plan.swap_named", { name })}>
          {t("workout.swap_title")}
        </Button>
        <Button
          size="small"
          variant="danger"
          disabled={!canRemove}
          aria-label={t("plan.remove_named", { name })}
          onClick={() => {
            withUndo(() => [removeEntity(member.id)], t("plan.removed", { name }), group.id);
            onRemoved();
          }}
        >
          {t("plan.remove")}
        </Button>
      </div>
    </div>
  );
}
