// The figures of an exercise, a superset's exercise and a superset as steppers (spec §7): what
// each shows, how far it goes and the change it makes. The sheet shows them all; the desktop's
// column shows a value per row and opens its steppers in place (ItemFigures.tsx).
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { fromDisplay, stepFor, toDisplay } from "../../lib/units";
import type { Increments } from "../../lib/warmup";
import { formatTarget, formatWeight } from "../workout/format";
import {
  DIFFERENT,
  setHighestReps,
  setLowestReps,
  setMetres,
  setRest,
  setSeconds,
  setSetCount,
  setStartingWeight,
  shared,
} from "./allSets";
import { stepKgOf } from "./figures";
import { formatRest } from "./format";
import {
  type ExerciseItem,
  type GroupItem,
  type GroupMember,
  MAX_GROUP_ROUNDS,
  MAX_REPS,
  MAX_REST_S,
  type SetPrescription,
  update,
} from "./ops";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";
import type { PlanIntent } from "./usePlanMutation";

const REST_STEP_S = 15;
const SECONDS_STEP = 5;
const METRES_STEP = 50;
const MAX_SETS = 20;

export interface FigureStepper {
  key: string;
  label: string;
  less: string;
  more: string;
  value: number | null | typeof DIFFERENT;
  step: number;
  /** See Stepper. */
  grid?: boolean;
  min: number;
  max: number;
  unit?: string;
  format?: (value: number) => string;
  read?: (typed: string) => number | null | undefined;
  empty?: string;
  onChange: (value: number) => void;
}

export interface Figure {
  key: string;
  label: string;
  /** The value in words, for the desktop's row. */
  words: string;
  /** Empty for a target that only its own fields can change (intervals, mixed kinds). */
  steppers: FigureStepper[];
}

/** "2:30", or a bare number: minutes up to the longest rest there is, else seconds. */
export function readRest(typed: string): number | null | undefined {
  const text = typed.trim();
  if (text === "") return null;
  const [, minutes, seconds] = /^(\d+)(?::(\d{1,2}))?$/.exec(text) ?? [];
  if (minutes === undefined) return undefined;
  const whole = Number(minutes);
  if (seconds !== undefined) return whole * 60 + Number(seconds);
  return whole * 60 <= MAX_REST_S ? whole * 60 : whole;
}

function restStepper(
  t: TFunction,
  label: string,
  value: FigureStepper["value"],
  onChange: (seconds: number) => void,
): FigureStepper {
  return {
    key: "rest",
    label,
    less: t("plan.less_rest"),
    more: t("plan.more_rest"),
    value,
    step: REST_STEP_S,
    min: 0,
    max: MAX_REST_S,
    format: formatRest,
    read: readRest,
    onChange,
  };
}

const wordsOf = (t: TFunction, value: FigureStepper["value"], write: (n: number) => string) => {
  if (value === DIFFERENT) return t("plan.different");
  return value === null ? t("plan.none") : write(value);
};

type Holder = Pick<SetPrescription, "target" | "weight_kg">;

/** Makes one step, with the note "Sets: 4. Undo"; `itemId` is the row Undo goes back to. */
function useStep(itemId: string) {
  const { t } = useTranslation();
  const { withUndo } = usePlanNotes();
  return (label: string, value: string, intent: PlanIntent) =>
    withUndo(intent, t("plan.figure_set", { label, value }), itemId);
}

/** The target and weight, the same for an exercise's sets and for a superset's exercise. */
function useTargetFigures(
  itemId: string,
  id: string,
  slug: string,
  holders: Holder[],
): Figure[] {
  const { t, i18n } = useTranslation();
  const { units, figures, exerciseOf } = usePlan();
  const step = useStep(itemId);
  const { data: me } = useQuery(meQuery);
  const found: Figure[] = [];
  const kind = shared(holders.map((holder) => holder.target.kind));
  const targets = holders.map((holder) => holder.target);

  if (kind === "reps") {
    const reps = targets.flatMap((target) => (target.kind === "reps" ? [target] : []));
    const low = shared(reps.map((target) => target.min));
    const high = shared(reps.map((target) => target.max));
    const labels = { lowest: t("plan.lowest_reps"), highest: t("plan.highest_reps") };
    const stepper = (key: "lowest" | "highest", value: FigureStepper["value"]): FigureStepper => ({
      key,
      label: labels[key],
      less: t(key === "lowest" ? "plan.lowest_fewer" : "plan.highest_fewer"),
      more: t(key === "lowest" ? "plan.lowest_more" : "plan.highest_more"),
      value,
      step: 1,
      min: 1,
      max: MAX_REPS,
      onChange: (n) =>
        step(labels[key], String(n), (doc) =>
          (key === "lowest" ? setLowestReps : setHighestReps)(doc, id, n),
        ),
    });
    let words = t("plan.different");
    if (low !== DIFFERENT && high !== DIFFERENT)
      words = low === high ? String(low) : t("plan.reps_range", { min: low, max: high });
    found.push({
      key: "reps",
      label: t("plan.target_reps"),
      words,
      steppers: [stepper("lowest", low), stepper("highest", high)],
    });
  } else if (kind === "time" || kind === "distance") {
    const timed = kind === "time";
    const value = shared(
      targets.map((target) => {
        if (target.kind === "time") return target.max_s;
        return target.kind === "distance" ? target.meters : null;
      }),
    );
    const range = targets.some((target) => target.kind === "time" && target.min_s < target.max_s);
    const label = t(timed ? (range ? "plan.longest_s" : "plan.seconds") : "plan.metres");
    const written = new Set(targets.map((target) => formatTarget(t, target)));
    found.push({
      key: "target",
      label: t(timed ? "plan.target_time" : "plan.target_distance"),
      words: written.size > 1 ? t("plan.different") : [...written][0]!,
      steppers: [
        {
          key: "target",
          label,
          less: t(timed ? "plan.less_seconds" : "plan.less_metres"),
          more: t(timed ? "plan.more_seconds" : "plan.more_metres"),
          value: written.size > 1 ? DIFFERENT : value,
          step: timed ? SECONDS_STEP : METRES_STEP,
          grid: true,
          min: 1,
          max: timed ? 7200 : 100_000,
          onChange: (n) =>
            step(label, String(n), (doc) => (timed ? setSeconds : setMetres)(doc, id, n)),
        },
      ],
    });
  } else {
    found.push({
      key: "target",
      label: t(kind === DIFFERENT ? "plan.col_target" : "plan.target_intervals"),
      words: new Set(targets.map((x) => formatTarget(t, x))).size > 1
        ? t("plan.different")
        : formatTarget(t, targets[0]!),
      steppers: [],
    });
  }

  const planned = holders.map((holder) =>
    Number(holder.weight_kg ?? 0) > 0 ? holder.weight_kg! : null,
  );
  const measure = exerciseOf(slug)?.measure ?? figures.get(id)?.exercise?.measure;
  if (measure === "weight_reps" || planned.some((kg) => kg !== null)) {
    const kg = shared(planned.map((weight) => (weight === null ? null : Number(weight).toFixed(3))));
    const stepKg = stepKgOf(
      figures.get(id),
      slug,
      exerciseOf(slug)?.equipment,
      me?.settings.increments as Increments | undefined,
    );
    found.push({
      key: "weight",
      label: t("plan.starting_weight"),
      words:
        kg === DIFFERENT
          ? t("plan.different")
          : kg === null
            ? t("plan.none")
            : formatWeight(kg, units, i18n.language),
      steppers: [
        {
          key: "weight",
          label: t("plan.starting_weight"),
          less: t("plan.less_weight"),
          more: t("plan.more_weight"),
          value: kg === DIFFERENT || kg === null ? kg : toDisplay(kg, units),
          step: stepFor(units, stepKg),
          min: 0,
          max: units === "kg" ? 1000 : 2200,
          unit: units,
          empty: t("plan.none"),
          // Nothing on the bar is no planned weight.
          onChange: (n) => {
            const next = n > 0 ? fromDisplay(n, units) : null;
            const words = next ? formatWeight(next, units, i18n.language) : t("plan.none");
            step(t("plan.starting_weight"), words, (doc) => setStartingWeight(doc, id, next));
          },
        },
      ],
    });
  }
  return found;
}

export function useExerciseFigures(item: ExerciseItem): Figure[] {
  const { t } = useTranslation();
  const step = useStep(item.id);
  const target = useTargetFigures(item.id, item.id, item.exercise, item.sets);
  const rest = shared(item.sets.map((set) => set.rest_s ?? 60));
  return [
    {
      key: "sets",
      label: t("plan.sets"),
      words: String(item.sets.length),
      steppers: [
        {
          key: "sets",
          label: t("plan.sets"),
          less: t("plan.fewer_sets"),
          more: t("plan.more_sets"),
          value: item.sets.length,
          step: 1,
          min: 1,
          max: Math.max(MAX_SETS, item.sets.length),
          onChange: (n) =>
            step(t("plan.sets"), String(n), (doc) => setSetCount(doc, item.id, n)),
        },
      ],
    },
    ...target,
    {
      key: "rest",
      label: t("plan.rest"),
      words: wordsOf(t, rest, formatRest),
      steppers: [
        restStepper(t, t("plan.rest"), rest, (n) =>
          step(t("plan.rest"), formatRest(n), (doc) => setRest(doc, item.id, n)),
        ),
      ],
    },
  ];
}

export function useMemberFigures(group: GroupItem, member: GroupMember): Figure[] {
  return useTargetFigures(group.id, member.id, member.exercise, [member]);
}

export function useGroupFigures(group: GroupItem): Figure[] {
  const { t } = useTranslation();
  const step = useStep(group.id);
  return [
    {
      key: "rounds",
      label: t("plan.rounds"),
      words: String(group.rounds),
      steppers: [
        {
          key: "rounds",
          label: t("plan.rounds"),
          less: t("plan.fewer_rounds"),
          more: t("plan.more_rounds"),
          value: group.rounds,
          step: 1,
          min: 1,
          max: MAX_GROUP_ROUNDS,
          onChange: (rounds) =>
            step(t("plan.rounds"), String(rounds), () => [update(group.id, { rounds })]),
        },
      ],
    },
    {
      key: "rest",
      label: t("plan.rest_after_round"),
      words: formatRest(group.rest_after_round_s),
      steppers: [
        restStepper(t, t("plan.rest_after_round"), group.rest_after_round_s, (n) =>
          step(t("plan.rest_after_round"), formatRest(n), () => [
            update(group.id, { rest_after_round_s: n }),
          ]),
        ),
      ],
    },
  ];
}
