// The rules of "Adjust today" (adjust-today design §4): which exercises a body part's button leaves
// out, and what the sheet's rows are. Pure functions; the changes themselves are applied by the
// reducer (`withAdjustments`).
import { isWarmup as isWarmupSection } from "../today/workoutList";
import {
  type Block,
  factsOf,
  isWarmup,
  liveSets,
  type Member,
  type PlannedSet,
  stepKey,
  type WorkoutState,
} from "./workoutMachine";

export const BODY_PARTS = ["legs", "back", "chest", "shoulders", "arms", "core"] as const;
export type BodyPart = (typeof BODY_PARTS)[number];

const PART: Record<string, BodyPart> = {
  quadriceps: "legs",
  hamstrings: "legs",
  glutes: "legs",
  calves: "legs",
  adductors: "legs",
  abductors: "legs",
  lats: "back",
  "middle back": "back",
  "lower back": "back",
  traps: "back",
  chest: "chest",
  shoulders: "shoulders",
  neck: "shoulders",
  biceps: "arms",
  triceps: "arms",
  forearms: "arms",
  abdominals: "core",
};

/** The body parts an exercise with these main muscles belongs to; it can be in two. */
export function partsOf(primaryMuscles: string[]): BodyPart[] {
  const parts = new Set(primaryMuscles.map((muscle) => PART[muscle]));
  return BODY_PARTS.filter((part) => parts.has(part));
}

const workingSets = (m: Member): PlannedSet[] => m.sets.filter((set) => !isWarmup(set));

/** How many of a member's working sets are done, both sides where it has two; `over`: all sets are. */
export function setsDone(state: WorkoutState, m: Member): { done: number; all: number; over: boolean } {
  const logged = new Set(liveSets(state).map((set) => set.stepKey));
  const steps = (set: PlannedSet) =>
    (set.sides.length > 0 ? set.sides : [null]).map((side) => logged.has(stepKey(set, side)));
  const sets = workingSets(m);
  return {
    done: sets.filter((set) => steps(set).every(Boolean)).length,
    all: sets.length,
    over: m.sets.length > 0 && m.sets.every((set) => steps(set).every(Boolean)),
  };
}

/** The sections that are a warm-up, as Today recognises them. */
function warmupSections({ prepared }: WorkoutState): Map<string, string> {
  const sections = prepared.session_template.workout.sections ?? [];
  return new Map(
    sections.filter((s) => isWarmupSection(s, prepared.items)).map((s) => [s.id, s.name ?? ""]),
  );
}

/**
 * The parts today's exercises mainly work, in a fixed order, each with its exercises. Not the
 * warm-up, which has its own switch, nor what is finished: leaving out a part does not touch it.
 */
export function bodyParts(state: WorkoutState): { part: BodyPart; itemIds: string[] }[] {
  const warmups = warmupSections(state);
  const open = state.blocks
    .filter((block) => !warmups.has(block.sectionId))
    .flatMap((block) => block.members)
    .filter((m) => !setsDone(state, m).over)
    .map((m) => ({ itemId: m.itemId, parts: partsOf(factsOf(state, m.slug).primaryMuscles) }));
  return BODY_PARTS.map((part) => ({
    part,
    itemIds: open.filter((m) => m.parts.includes(part)).map((m) => m.itemId),
  })).filter(({ itemIds }) => itemIds.length > 0);
}

/** Whether all of these are off: how the button of their part, or the warm-up's switch, stands. */
export const allOff = (off: string[], itemIds: string[]) => itemIds.every((id) => off.includes(id));

/** All of them off: on again. Else all off. */
export function togglePart(off: string[], itemIds: string[]): string[] {
  const others = off.filter((id) => !itemIds.includes(id));
  return allOff(off, itemIds) ? others : [...others, ...itemIds];
}

export type AdjustRow =
  | { kind: "warmup"; key: string; name: string; members: Member[]; over: boolean }
  | { kind: "exercise"; key: string; member: Member; group: Block["group"] };

/** One row per exercise, in order; a warm-up section is one row. */
export function adjustRows(state: WorkoutState): AdjustRow[] {
  const warmups = warmupSections(state);
  const rows: AdjustRow[] = [];
  for (const block of state.blocks) {
    const name = warmups.get(block.sectionId);
    if (name === undefined || block.sectionId === "") {
      for (const member of block.members) {
        rows.push({ kind: "exercise", key: member.itemId, member, group: block.group });
      }
      continue;
    }
    const over = block.members.every((m) => setsDone(state, m).over);
    const row = rows.find((r) => r.kind === "warmup" && r.key === block.sectionId);
    if (row?.kind === "warmup") {
      row.members.push(...block.members);
      row.over &&= over;
    } else {
      rows.push({ kind: "warmup", key: block.sectionId, name, members: [...block.members], over });
    }
  }
  return rows;
}
