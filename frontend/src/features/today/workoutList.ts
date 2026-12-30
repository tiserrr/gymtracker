// What Today says about a prepared workout (spec redesign §3, pictures today-*): its rows with
// last time and today's figures, and the short line under its name. Pure functions.
import type { TFunction } from "i18next";

import { photoSrc } from "../../components/photoCrops";
import { plainText } from "../../lib/markdown";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { joinNames, lastFigures } from "../workout/format";
import { bestSet } from "../workout/rewards";
import { createWorkout, type PreparedWorkout, type SetValues } from "../workout/workoutMachine";
import { listNames } from "./weekLine";

export interface WorkoutRow {
  key: string;
  name: string;
  slug: string;
  src: string | null;
  /** "superset with Lateral raise", on the first exercise of a group. */
  together?: string;
  /** A warm-up section: `last` is its moves and `today` its minutes. */
  warmup?: boolean;
  last?: string;
  today?: string;
}

/** About two lines of the short line on a phone. */
const LONGEST_LINE = 60;

export function capitalised(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** "cable_row" -> "Cable row": for an exercise deleted from the library. */
export function readableSlug(slug: string): string {
  return capitalised(slug.replace(/[_-]+/g, " ").trim());
}

type Section = NonNullable<PreparedWorkout["session_template"]["workout"]["sections"]>[number];

const exercisesIn = (item: NonNullable<Section["items"]>[number]) =>
  item.type === "exercise"
    ? [{ id: item.id, slug: item.exercise }]
    : item.members.map((m) => ({ id: m.id, slug: m.exercise }));

export const exercisesOf = (section: Section) => (section.items ?? []).flatMap(exercisesIn);

type Suggested = PreparedWorkout["items"];

/**
 * A plan has no kind of section, so a warm-up is known by its name. One that has a weight to
 * lift, planned or suggested, is work and is listed exercise by exercise.
 */
export function isWarmup(section: Section, suggestions: Suggested = []): boolean {
  if (!/warm[\s-]?up/i.test(section.name ?? "")) return false;
  const planned = (section.items ?? []).flatMap(
    (item): { weight_kg?: string | null }[] =>
      item.type === "exercise" ? item.sets : item.members,
  );
  const ids = new Set(exercisesOf(section).map((exercise) => exercise.id));
  const suggested = suggestions
    .filter((item) => ids.has(item.item_id))
    .flatMap((item) => item.suggestion.sets);
  return !(
    planned.some((set) => Number(set.weight_kg) > 0) || suggested.some((set) => Number(set.kg) > 0)
  );
}

function lookup(prepared: PreparedWorkout) {
  const byId = new Map(prepared.items.map((item) => [item.item_id, item]));
  return ({ id, slug }: { id: string; slug: string }) => {
    const { exercise, last } = byId.get(id) ?? {};
    return {
      name: exercise?.name ?? readableSlug(slug),
      src: photoSrc(slug, exercise?.images ?? []),
      mobility: exercise?.pattern === "mobility",
      last: last?.sets ?? [],
    };
  };
}

export function workoutRows(
  t: TFunction,
  prepared: PreparedWorkout,
  units: Units,
  locale: string,
): WorkoutRow[] {
  const find = lookup(prepared);
  // Today's figures are the ones Lift will start from: the workout as it would be built now.
  const built = createWorkout({ sessionId: "", planId: null, prepared });
  const toDo = new Map(
    built.blocks.flatMap((block) =>
      block.members.map((m) => [m.itemId, m.sets.filter((s) => s.kind === "working")] as const),
    ),
  );
  const figures = (set: SetValues | undefined) =>
    set && (lastFigures(t, set, units, locale) || undefined);

  return (prepared.session_template.workout.sections ?? []).flatMap((section): WorkoutRow[] => {
    const exercises = exercisesOf(section);
    if (exercises.length === 0) return [];
    if (isWarmup(section, prepared.items)) {
      const seconds = prepared.prediction.by_section[section.id] ?? 0;
      return [
        {
          key: section.id,
          name: section.name!,
          slug: exercises[0]!.slug,
          src: find(exercises[0]!).src,
          warmup: true,
          last: t("today.moves", { count: exercises.length }),
          today: seconds > 0 ? t("today.minutes", { count: roundedMinutes(seconds) }) : undefined,
        },
      ];
    }
    return (section.items ?? []).flatMap((item) => {
      const members = exercisesIn(item);
      return members.map((member, index): WorkoutRow => {
        const { name, src, last } = find(member);
        const partners =
          item.type === "group" && index === 0
            ? members.slice(1).map((m) => find(m).name)
            : [];
        const kind =
          item.type === "group" && item.kind === "circuit" ? "circuit_with" : "superset_with";
        return {
          key: member.id,
          name,
          slug: member.slug,
          src,
          together:
            partners.length > 0
              ? t(`today.${kind}`, { names: joinNames(t, partners) })
              : undefined,
          last: figures(bestSet(last)),
          today: figures(bestSet(toDo.get(member.id)?.map((s) => s.values) ?? [])),
        };
      });
    });
  });
}

/** A Markdown rule: three or more of "-", "*" or "_" and nothing else. */
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

const withoutEndMarks = (text: string) => text.replace(/[\s.,;:]+$/, "");

/** Cut at a word, so that the line stays short; a joining word left at the end goes too. */
function cut(line: string, joiner?: string): string {
  if (line.length <= LONGEST_LINE) return line;
  const head = line.slice(0, LONGEST_LINE + 1);
  const space = head.lastIndexOf(" ");
  let kept = withoutEndMarks(head.slice(0, space > 0 ? space : LONGEST_LINE));
  if (joiner && kept.endsWith(` ${joiner}`)) kept = withoutEndMarks(kept.slice(0, -joiner.length));
  return `${kept}…`;
}

interface Described {
  name: string;
  mobility: boolean;
}

/**
 * The first line of the workout's notes, else its first three exercises; "" for none. Today
 * passes what was prepared, the plan list the plan itself and the library's names.
 */
export function dayLine(
  t: TFunction,
  workout: { notes?: string; sections?: Section[] },
  find: (exercise: { id: string; slug: string }) => Described,
  suggestions?: Suggested,
): string {
  const note = (workout.notes ?? "")
    .split("\n")
    .filter((line) => !RULE.test(line))
    .map((line) => withoutEndMarks(plainText(line.replace(/^[\s>]+/, ""))))
    .find(Boolean);
  if (note) return cut(note);

  const sections = workout.sections ?? [];
  const all = sections.flatMap(exercisesOf);
  const main = sections
    .filter((section) => !isWarmup(section, suggestions))
    .flatMap(exercisesOf)
    .filter((exercise) => !find(exercise).mobility);
  const names = (main.length > 0 ? main : all).slice(0, 3).map((exercise) => find(exercise).name);
  if (names.length === 0) return "";
  return cut(listNames(t, names), t("today.week.and", { a: "", b: "" }).trim());
}

export function shortLine(t: TFunction, prepared: PreparedWorkout): string {
  return dayLine(t, prepared.session_template.workout, lookup(prepared), prepared.items);
}
