// The workout being logged, as a pure reducer: `reduce(state, event, now) -> state`.
//
// Nothing here touches the network, the clock or random ids: `now` is passed in, and events that
// create something (SET_DONE, ADD_SET) carry the new id. That keeps every rule testable as plain
// data in, data out. The screen hands each change to `saveChange` (workoutStore.ts), which stores
// the sets that changed (`changedSets`) on this device; from there they are sent.
//
// How a prepared workout becomes something to walk through
// --------------------------------------------------------
// The plan's items become `blocks`, in order:
//
//   an exercise item  -> a block with one member; its sets are the warm-ups, then the working sets
//   a group item      -> a block with one member per exercise; each member has one set per round
//
// A set done on "each" side is done twice, starting with the item's `start_side` (default right);
// both halves share the set's position (`set_index`), as the API expects.
//
// The cursor says what to do now. The brief names it {itemIndex, setIndex, side}; groups need one
// more coordinate, so it is {itemIndex, memberIndex, setIndex, side}: `itemIndex` is the block,
// `setIndex` is the set (for a group, the round), `memberIndex` the exercise inside the block.
// Walking order inside a block: for each setIndex, each member that has that set, each side.
// So a superset goes A1, B1, rest, A2, B2, rest. The cursor is never stored by hand: after every
// event it is recomputed as the first step that is not logged yet of a member that is not skipped.
// That makes skipping, adding, removing and moving safe, and a resumed workout lands right.
//
// Skipping (adjust-today design §5) is per member: in a superset the partner goes on with its
// rounds and rest. It is a matter of today only, never a change offered for the plan.
//
// Rest: after a set, its own `rest_s`; between the two sides of a set, none; inside a group,
// none between members and `rest_after_round_s` after the last member with something to do in
// the round. Skipping what was left of a round ends it too: its rest then runs from the last set
// logged in it (`restOfRound`).
//
// How a workout ends (spec §4.4): whatever leaves nothing to do finishes it, so the last set
// logged, the last open exercise skipped or the last open set taken out all give "finished"
// with no Finish to press. If no set is logged at all it does not finish: the phase is "empty"
// (status still active) until an exercise is brought back. Finish (FINISH) stays for ending
// early. Adding a set or bringing back an exercise reopens a finished workout.
//
// Fixing a set (spec §4.3, §4.6): a logged set can be edited, removed and restored, also after
// the workout. A removed set stays in `sets` with `removed: true` (the server is told to delete
// it), so its step is free again and the cursor goes back to it. `liveSets` is what counts.
//
// Prefill: where a working set's starting figures come from, first match wins:
//
//   1. today's suggestion for it;
//   2. else last time's set at the same position (`set_index`);
//   3. else the previous set of the same exercise and side logged in this workout, as logged
//      (a later fix to it included): the one with the highest position before this set's;
//   4. else the plan (its weight; the target's reps, seconds or metres);
//   5. else nothing (no weight).
//
// 1, 2 and 4 are fixed when the workout is built (`prefillFor`). 3 changes as sets are logged,
// fixed and removed, so after every event `carryForward` refills the working sets not started
// yet: none of their halves logged, and not changed by the user (`adjusted`), whose figures are
// never overwritten. Warm-ups neither take nor give figures. An added set has no suggestion or last
// time; with nothing logged before it, it keeps the figures of the set before it, which it was
// copied from.
//
// Swapping and adding (adjust-today design §7, §8). Another exercise takes the place of a member's
// sets not started: they get its sides, target and figures (exerciseSwap.ts), the logged ones stay
// with the old one. A set with one side logged is done; its other side goes. An added exercise is a
// block at the end that the template does not have. The prefill of both, first match wins: the
// weight typed at the swap (the reps then follow the set before); its own last time at the same
// place; the previous set logged of it; else last time's last set, or no weight and the target's
// lowest. Sets logged before a swap were another exercise: they never seed it.
// `factsOf` is the one place that knows an exercise's name, step, last time and bests.
import type { components } from "../../api/schema";
import type { Marks } from "../../lib/bests";
import { MAX_GROUP_ROUNDS, NEW_REST_S, NEW_TARGET } from "../plan/ops";
import { readableSlug } from "../today/workoutList";
import type { ListedExercise } from "./exerciseList";
import {
  convertSides,
  firstValues,
  lastAt,
  type SwapChoice,
  targetFor,
} from "./exerciseSwap";
import { itemSeconds } from "./predict";

type Schemas = components["schemas"];
export type Totals = Schemas["Totals"];
/**
 * A prepared workout as the phone holds it. `totals` is null when not known: kept by a version
 * that had no totals (offline/upgrade.ts). Null is never read as zero, which would hand out
 * the first plates again; while it is null there is no goal, plate or record.
 */
export type PreparedWorkout = Omit<Schemas["PreparedWorkout"], "totals"> & {
  totals: Totals | null;
};
export type PreparedItem = Schemas["PreparedItem"];
export type LastSet = Schemas["LastSetOut"];
export type SuggestionReason = Schemas["Suggestion"]["reason"];
export type Target = Schemas["SetPrescription-Output"]["target"];
export type PlanSide = "each" | "left" | "right" | null;
export type Side = "left" | "right";
export type SetKind = "warmup" | "working";
export type Phase = "lift" | "rest" | "done" | "empty";

/** Spec §9.4 and the time prediction (WARMUP_REST_S): the pause after a warm-up set. */
export const WARMUP_REST_S = 60;
const REST_ADD_MS = 30_000;
/** The plan document's upper bound for a group's rounds, shared with the plan editor. */
export { MAX_GROUP_ROUNDS };
/** The API's upper bound for `rest_taken_s` (two hours). */
const MAX_REST_S = 7200;
/** The longest time Finish shows: a workout left open overnight is not a 14-hour workout. */
export const MAX_WORKOUT_S = 24 * 60 * 60;

/** The figures of a set, with the API's field names. `kg` is a decimal string (lib/units.ts). */
export interface SetValues {
  kg: string | null;
  reps: number | null;
  duration_s: number | null;
  distance_m: number | null;
}

export type AdjustField = keyof SetValues;

/** One set to do today, prefilled from the suggestion. */
export interface PlannedSet {
  /** Unique in this session. */
  key: string;
  /** The plan's set id; null for warm-ups and group rounds (they have none). */
  prescriptionId: string | null;
  /** Added during this session. */
  added: boolean;
  kind: SetKind;
  /** Position among the sets of its kind: the API's `set_index`. */
  index: number;
  /** The sides in the order they are done; empty when sides do not apply. */
  sides: Side[];
  planSide: PlanSide;
  restS: number;
  target: Target;
  planWeightKg: string | null;
  values: SetValues;
  /** The user changed its figures (ADJUST): the prefill leaves them as they are. */
  adjusted: boolean;
}

export interface Member {
  /** The exercise item id, or the group member id: the API's `item_id`. */
  itemId: string;
  plannedSlug: string;
  slug: string;
  name: string;
  measure: string;
  /** Index into `prepared.items`, or -1 if the API sent nothing for it. */
  preparedIndex: number;
  sets: PlannedSet[];
  /** "user": skipped or left out on purpose; "unlogged": not done by the finish. */
  skipped: null | "user" | "unlogged";
  /** Swapped in or added: whether it is done one side at a time. Null: the plan's own exercise
   * (or a swap of an older version, which kept the plan's sides). */
  eachSide: boolean | null;
  /** The weight typed at the swap; null: none. */
  typedKg: string | null;
  /** Its sets before the first swap, for swapping back. */
  before: PlannedSet[] | null;
}

export interface Block {
  /** The plan item id (an exercise item or a group). */
  id: string;
  sectionId: string;
  group: { kind: "superset" | "circuit"; restAfterRoundS: number } | null;
  members: Member[];
}

export interface Cursor {
  itemIndex: number;
  memberIndex: number;
  setIndex: number;
  side: Side | null;
}

export interface LoggedSet extends SetValues {
  id: string;
  /** Which planned step this was (null for a set restored that no longer matches the plan). */
  stepKey: string | null;
  itemId: string;
  sectionId: string;
  slug: string;
  setIndex: number;
  kind: SetKind;
  side: Side | null;
  pain: number | null;
  note: string | null;
  restTakenS: number | null;
  startedAt: number;
  completedAt: number;
  /** Last-write-wins stamp for sync; strictly increases per record. */
  updatedAt: number;
  /** Taken out by the user: kept so it can be restored, sent to the server as deleted. */
  removed: boolean;
}

/** What the user changed against the plan during the session (offered at the end). */
export type PlannedChange =
  | { type: "swap"; itemId: string; from: string; to: string }
  | { type: "add_set"; itemId: string }
  | { type: "remove_set"; itemId: string }
  | { type: "move"; itemId: string; toIndex: number };

/** What the sheet "Adjust today" changes (adjust-today design §4). */
export interface Adjustments {
  /** Every member that is off, not only the ones changed. */
  off: string[];
  swaps: Record<string, SwapChoice>;
  added: { itemId: string; choice: SwapChoice; sets: number }[];
}

export interface WorkoutState {
  sessionId: string;
  /** The user whose workout it is (offline/owner.ts); absent: not known. */
  owner?: string;
  planId: string | null;
  prepared: PreparedWorkout;
  blocks: Block[];
  cursor: Cursor | null;
  phase: Phase;
  status: "active" | "finished";
  startedAt: number | null;
  endedAt: number | null;
  /** When the set now being lifted started: the end of the last rest. */
  liftStartedAt: number | null;
  restEndsAt?: number;
  /** When the current rest started, for the progress line. */
  restStartedAt?: number;
  /** The live set logged last: the one pain and notes edit. */
  lastSetId: string | null;
  /** The set the running rest belongs to; its rest time is written there when the rest ends. */
  restSetId: string | null;
  /**
   * The set whose rest has played its reward (spec §4.2), so it plays once per rest: not again
   * after a reload or an edit; on Finish `finishRewardKey` (spec §4.4). Only this phone's
   * memory; the server is not told.
   */
  rewardedSetId: string | null;
  sets: Record<string, LoggedSet>;
  /** Every exercise swapped in or added, by slug, as the list of all exercises had it then. */
  exercises: Record<string, ListedExercise>;
  plannedChanges: PlannedChange[];
  /** Last-write-wins stamp of the session record (status, times, snapshot). */
  sessionUpdatedAt: number;
}

export type WorkoutEvent =
  | { type: "START" }
  | { type: "ADJUST"; field: "kg"; value: string | null }
  | { type: "ADJUST"; field: "reps" | "duration_s" | "distance_m"; value: number }
  | { type: "SET_DONE"; setId: string }
  | { type: "REST_ADD_30" }
  | { type: "REST_SKIP" }
  | { type: "REST_ELAPSED" }
  | { type: "SET_PAIN"; setId: string; value: number | null }
  | { type: "SET_NOTE"; setId: string; note: string }
  /** The planned exercise itself: back to the plan. */
  | { type: "SWAP"; itemId: string; to: SwapChoice }
  /** Adjust today, all at once: what is left out, swapped and added. */
  | { type: "ADJUST_TODAY"; adjustments: Adjustments }
  /** `itemId`: a member's; without it the exercise on screen. */
  | { type: "SKIP_ITEM"; itemId?: string }
  /** `blockId`: the exercise or superset; without it the one the user is on. */
  | { type: "ADD_SET"; setKey: string; blockId?: string }
  | { type: "REMOVE_SET"; blockId?: string }
  /** Undo of REMOVE_SET: the sets it took, one per member, in order. */
  | { type: "PUT_BACK_SET"; blockId: string; sets: PlannedSet[] }
  | { type: "MOVE_ITEM"; itemId: string; toIndex: number }
  | { type: "FINISH" }
  | { type: "SET_EDIT"; setId: string; values: Partial<SetValues> }
  | { type: "SET_REMOVE"; setId: string }
  | { type: "REWARD_SHOWN"; setId: string }
  | { type: "SET_RESTORE"; setId: string }
  | { type: "UNSKIP_ITEM"; itemId: string }
  | { type: "RESUME_EMPTY" };

// --- Building the workout -----------------------------------------------------------------

function sidesFor(side: PlanSide | undefined, startSide: Side): Side[] {
  if (side === "each") return startSide === "right" ? ["right", "left"] : ["left", "right"];
  return side ? [side] : [];
}

function plannedValues(
  target: Target,
  index: number,
  planWeightKg: string | null,
  item: PreparedItem | undefined,
): SetValues {
  const suggested = item?.suggestion.sets ?? [];
  const suggestion = suggested.length
    ? suggested[Math.min(index, suggested.length - 1)]
    : undefined;
  const last = item?.last?.sets.find((s) => s.set_index === index);
  return {
    kg: suggestion?.kg ?? last?.kg ?? planWeightKg,
    reps: target.kind === "reps" ? (suggestion?.reps ?? last?.reps ?? target.min) : null,
    duration_s:
      target.kind === "time"
        ? (last?.duration_s ?? target.min_s)
        : target.kind === "intervals"
          ? target.rounds * (target.work_s + target.easy_s)
          : null,
    distance_m: target.kind === "distance" ? (last?.distance_m ?? target.meters) : null,
  };
}

function member(
  prepared: PreparedWorkout,
  itemId: string,
  slug: string,
  sets: (item: PreparedItem | undefined) => PlannedSet[],
): Member {
  const preparedIndex = prepared.items.findIndex((p) => p.item_id === itemId);
  const item = prepared.items[preparedIndex];
  return {
    itemId,
    plannedSlug: slug,
    slug,
    name: item?.exercise?.name ?? readableSlug(slug),
    measure: item?.exercise?.measure ?? "weight_reps",
    preparedIndex,
    sets: sets(item),
    skipped: null,
    eachSide: null,
    typedKg: null,
    before: null,
  };
}

function buildBlocks(prepared: PreparedWorkout): Block[] {
  const blocks: Block[] = [];
  for (const section of prepared.session_template.workout.sections ?? []) {
    for (const item of section.items ?? []) {
      if (item.type === "exercise") {
        const startSide = item.start_side ?? "right";
        const exercise = member(prepared, item.id, item.exercise, (p) => [
          ...(p?.warmups ?? []).map((w, i): PlannedSet => ({
            key: `${item.id}:w${i}`,
            prescriptionId: null,
            added: false,
            kind: "warmup",
            index: i,
            sides: [],
            planSide: null,
            restS: WARMUP_REST_S,
            target: { kind: "reps", min: w.reps, max: w.reps },
            planWeightKg: w.kg,
            values: { kg: w.kg, reps: w.reps, duration_s: null, distance_m: null },
            adjusted: false,
          })),
          ...item.sets.map((s, i): PlannedSet => ({
            key: `${item.id}:${s.id}`,
            prescriptionId: s.id,
            added: false,
            kind: "working",
            index: i,
            sides: sidesFor(s.side, startSide),
            planSide: s.side ?? null,
            restS: s.rest_s,
            target: s.target,
            planWeightKg: s.weight_kg ?? null,
            values: plannedValues(s.target, i, s.weight_kg ?? null, p),
            adjusted: false,
          })),
        ]);
        blocks.push({ id: item.id, sectionId: section.id, group: null, members: [exercise] });
      } else {
        const members = item.members.map((m) =>
          member(prepared, m.id, m.exercise, (p) =>
            Array.from({ length: item.rounds }, (_, round) => ({
              key: `${m.id}:r${round}`,
              prescriptionId: null,
              added: false,
              kind: "working" as const,
              index: round,
              sides: sidesFor(m.side, "right"),
              planSide: m.side ?? null,
              restS: 0,
              target: m.target,
              planWeightKg: m.weight_kg ?? null,
              values: plannedValues(m.target, round, m.weight_kg ?? null, p),
              adjusted: false,
            })),
          ),
        );
        blocks.push({
          id: item.id,
          sectionId: section.id,
          group: { kind: item.kind, restAfterRoundS: item.rest_after_round_s },
          members,
        });
      }
    }
  }
  return blocks;
}

export function createWorkout(args: {
  sessionId: string;
  planId: string | null;
  prepared: PreparedWorkout;
  owner?: string;
}): WorkoutState {
  const blocks = buildBlocks(args.prepared);
  return {
    sessionId: args.sessionId,
    owner: args.owner,
    planId: args.planId,
    prepared: args.prepared,
    blocks,
    cursor: findCursor(blocks, {}),
    phase: "lift",
    status: "active",
    startedAt: null,
    endedAt: null,
    liftStartedAt: null,
    lastSetId: null,
    restSetId: null,
    rewardedSetId: null,
    sets: {},
    exercises: {},
    plannedChanges: [],
    sessionUpdatedAt: 0,
  };
}

// --- What is known of an exercise ---------------------------------------------------------

export interface ExerciseFacts {
  name: string;
  equipment: string;
  measure: string;
  primaryMuscles: string[];
  images: string[];
  stepKg: string;
  /** Last time's sets; empty: never done, or not known. */
  last: LastSet[];
  /** Before today; null: never done (or not known). */
  marks: Marks | null;
  /** Its weight is held (spec §5.3): no goal. */
  held: boolean;
  /** The learned pace factor; null: none (a planned exercise's is in the server's prediction). */
  pace: number | null;
}

/** Reasons a weight was held (spec §5.3): such a lift has no goal. */
export const HELD: ReadonlySet<string> = new Set(["hold_pain", "deload"]);

/**
 * What is known of an exercise of this workout: as the plan prepared it, else as it was swapped in
 * or added, else as a substitute (a swap by an older version kept no more than that).
 */
export function factsOf(state: WorkoutState, slug: string): ExerciseFacts {
  const unknown: ExerciseFacts = {
    name: readableSlug(slug),
    equipment: "",
    measure: "weight_reps",
    primaryMuscles: [],
    images: [],
    stepKg: "2.500",
    last: [],
    marks: null,
    held: false,
    pace: null,
  };
  const items = state.blocks.flatMap((block) =>
    block.members.flatMap((m) => {
      const item = state.prepared.items[m.preparedIndex];
      return item ? [{ item, plannedSlug: m.plannedSlug }] : [];
    }),
  );
  const planned = items.find((i) => i.plannedSlug === slug)?.item;
  if (planned) {
    const { exercise } = planned;
    return {
      ...unknown,
      ...(exercise && {
        name: exercise.name,
        equipment: exercise.equipment,
        measure: exercise.measure,
        primaryMuscles: exercise.primary_muscles,
        images: exercise.images,
      }),
      stepKg: planned.step_kg,
      last: planned.last?.sets ?? [],
      marks: planned.marks,
      held: HELD.has(planned.suggestion.reason),
    };
  }
  const listed = state.exercises[slug];
  if (listed) {
    return {
      name: listed.name,
      equipment: listed.equipment,
      measure: listed.measure,
      primaryMuscles: listed.primary_muscles,
      images: listed.images,
      stepKg: listed.step_kg,
      last: listed.done?.last?.sets ?? [],
      marks: listed.done?.marks ?? null,
      held: (listed.done?.held ?? null) !== null,
      pace: listed.pace,
    };
  }
  for (const { item } of items) {
    const substitute = item.substitutes.find((s) => s.slug === slug);
    if (!substitute) continue;
    return {
      ...unknown,
      name: substitute.name,
      equipment: substitute.equipment,
      measure: substitute.measure,
      primaryMuscles: substitute.primary_muscles,
      images: substitute.images,
      stepKg: item.step_kg,
      marks: item.substitute_marks[slug] ?? null,
      held: substitute.held !== null,
    };
  }
  return unknown;
}

/** Another exercise than the plan's is in this place: swapped in, or added. */
export const isBrought = (m: Member): boolean => m.eachSide !== null || m.slug !== m.plannedSlug;

/** The blocks the plan does not have: exercises added to this workout. */
export function addedBlocks({ blocks, prepared }: Pick<WorkoutState, "blocks" | "prepared">): Block[] {
  const sections = prepared.session_template.workout.sections ?? [];
  const planned = new Set(sections.flatMap((s) => (s.items ?? []).map((item) => item.id)));
  // Its first set is numbered after it (`addedSetKey`); an item taken out of the plan meanwhile is
  // no added exercise.
  return blocks.filter((b) => !planned.has(b.id) && b.members[0]?.sets[0]?.key === addedSetKey(b.id, 0));
}

/** Also the set's id in the snapshot and in the plan (at most 64 characters: a uuid and this). */
export const addedSetKey = (itemId: string, index: number) => `${itemId}:${index}`;

// --- Walking ------------------------------------------------------------------------------

export function stepKey(set: PlannedSet, side: Side | null): string {
  return `${set.key}|${side ?? "both"}`;
}

/** Nothing of this block is to be done: every member is skipped. */
export function isOut(block: Block): boolean {
  return block.members.every((m) => m.skipped !== null);
}

/** Every step of a block, in the order they are done (skipped members included). */
export function* blockSteps(block: Block, itemIndex: number): Generator<Cursor> {
  const rounds = Math.max(0, ...block.members.map((m) => m.sets.length));
  for (let setIndex = 0; setIndex < rounds; setIndex++) {
    for (let memberIndex = 0; memberIndex < block.members.length; memberIndex++) {
      const set = block.members[memberIndex]!.sets[setIndex];
      if (!set) continue;
      for (const side of set.sides.length ? set.sides : [null]) {
        yield { itemIndex, memberIndex, setIndex, side };
      }
    }
  }
}

function plannedSetAt(blocks: Block[], cursor: Cursor): PlannedSet {
  return blocks[cursor.itemIndex]!.members[cursor.memberIndex]!.sets[cursor.setIndex]!;
}

/** The sets that count: logged and not removed, oldest first. */
export function liveSets(state: Pick<WorkoutState, "sets">): LoggedSet[] {
  return Object.values(state.sets)
    .filter((s) => !s.removed)
    .sort((a, b) => a.completedAt - b.completedAt || a.id.localeCompare(b.id));
}

/** The steps of a planned set: one per side, or one. */
export const stepsOf = (set: PlannedSet): string[] =>
  (set.sides.length ? set.sides : [null]).map((side) => stepKey(set, side));

/** A planned set with at least one half logged (and not removed). */
const isLogged = (set: PlannedSet, done: Set<string>) => stepsOf(set).some((step) => done.has(step));

/** Every half of a planned set is logged. */
const isComplete = (set: PlannedSet, done: Set<string>) =>
  stepsOf(set).every((step) => done.has(step));

/** The steps a live set fills. A removed set frees its step. */
function doneKeys(sets: Record<string, LoggedSet>): Set<string> {
  return new Set(liveSets({ sets }).flatMap((s) => (s.stepKey ? [s.stepKey] : [])));
}

function findCursor(blocks: Block[], sets: Record<string, LoggedSet>): Cursor | null {
  const done = doneKeys(sets);
  for (const [itemIndex, block] of blocks.entries()) {
    for (const cursor of blockSteps(block, itemIndex)) {
      if (block.members[cursor.memberIndex]!.skipped) continue;
      if (!done.has(stepKey(plannedSetAt(blocks, cursor), cursor.side))) return cursor;
    }
  }
  return null;
}

/** The rest after the step just logged; `sets` has it already. */
function restAfter(blocks: Block[], cursor: Cursor, sets: Record<string, LoggedSet>): number {
  const block = blocks[cursor.itemIndex]!;
  const set = plannedSetAt(blocks, cursor);
  if (set.sides.length > 1 && cursor.side !== set.sides[set.sides.length - 1]) return 0;
  if (block.group) {
    // A partner that is skipped, or that did this round before (its other half was brought back
    // later), is not waited for: the round ends here, with its rest.
    const done = doneKeys(sets);
    const laterInRound = block.members.slice(cursor.memberIndex + 1).some((m) => {
      const later = m.sets[cursor.setIndex];
      return later !== undefined && !m.skipped && !isComplete(later, done);
    });
    return laterInRound ? 0 : block.group.restAfterRoundS;
  }
  return set.restS;
}

/** A strictly increasing stamp, so two edits in the same millisecond still order. */
export function stamp(previous: number, now: number): number {
  return Math.max(now, previous + 1);
}

function touchSession(state: WorkoutState, now: number): WorkoutState {
  return { ...state, sessionUpdatedAt: stamp(state.sessionUpdatedAt, now) };
}

const NO_REST = { restEndsAt: undefined, restStartedAt: undefined, restSetId: null } as const;

/**
 * The rest taken so far, written to the set the running rest belongs to (unless that set was
 * removed). Used when a rest ends, and when the workout ends during one.
 */
function writeRest(state: WorkoutState, now: number): WorkoutState {
  if (state.phase !== "rest") return state;
  const rested = state.restSetId ? state.sets[state.restSetId] : undefined;
  if (!rested || rested.removed) return state;
  const restTakenS = Math.min(
    MAX_REST_S,
    Math.max(0, Math.round((now - rested.completedAt) / 1000)),
  );
  return editSet(state, rested.id, { restTakenS }, now);
}

const sameCursor = (a: Cursor | null, b: Cursor | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.itemIndex === b.itemIndex &&
    a.memberIndex === b.memberIndex &&
    a.setIndex === b.setIndex &&
    a.side === b.side);

/**
 * Recompute the cursor of an active workout after a change, and the phase that follows: with
 * nothing left to do it finishes (at `now`), or is "empty" if no set counts. A finished workout
 * is left as it is: fixing its sets only fixes them.
 */
export function settle(state: WorkoutState, now: number): WorkoutState {
  if (state.status === "finished") return state;
  const cursor = findCursor(state.blocks, state.sets);
  if (cursor === null) {
    if (liveSets(state).length === 0) return { ...state, ...NO_REST, cursor, phase: "empty" };
    return touchSession(
      {
        ...writeRest(state, now),
        ...NO_REST,
        cursor,
        phase: "done",
        status: "finished",
        endedAt: now,
      },
      now,
    );
  }
  if (state.phase === "done" || state.phase === "empty") {
    return { ...state, cursor, phase: "lift", liftStartedAt: now };
  }
  return { ...state, cursor };
}

/** A finished workout made active again (a set added, an exercise brought back). */
function reopen(state: WorkoutState, now: number): WorkoutState {
  if (state.status !== "finished") return state;
  return touchSession(
    { ...state, status: "active", endedAt: null, phase: "lift", liftStartedAt: now },
    now,
  );
}

/**
 * A workout read back from this device. An older version stopped at "done" with the workout still
 * active, waiting for Finish; such a workout is finished now, at its last set.
 * Its sets still to do follow the sets logged before them, as after any event.
 */
export function settleLoaded(state: WorkoutState): WorkoutState {
  if (state.status !== "active" || state.phase !== "done") return carryForward(state);
  const last = liveSets(state).at(-1);
  return carryForward(
    settle({ ...state, phase: "lift" }, last?.completedAt ?? state.sessionUpdatedAt),
  );
}

function editSet(state: WorkoutState, setId: string, edit: Partial<LoggedSet>, now: number) {
  const set = state.sets[setId];
  if (!set) return state;
  return {
    ...state,
    sets: { ...state.sets, [setId]: { ...set, ...edit, updatedAt: stamp(set.updatedAt, now) } },
  };
}

function mapBlock(state: WorkoutState, index: number, edit: (block: Block) => Block): Block[] {
  return state.blocks.map((block, i) => (i === index ? edit(block) : block));
}

/** The block the user is on: the cursor's, else (all done) the last one with logged sets. */
export function currentBlockIndex(state: WorkoutState): number {
  if (state.cursor) return state.cursor.itemIndex;
  const last = state.lastSetId ? state.sets[state.lastSetId] : undefined;
  return state.blocks.findIndex((b) => b.members.some((m) => m.itemId === last?.itemId));
}

/** The exercise on screen, else (all done) the one of the last logged set. */
export function currentMember(state: WorkoutState): Member | undefined {
  const members = state.blocks[currentBlockIndex(state)]?.members;
  if (state.cursor) return members?.[state.cursor.memberIndex];
  const last = state.lastSetId ? state.sets[state.lastSetId] : undefined;
  return members?.find((m) => m.itemId === last?.itemId);
}

function isStarted(state: WorkoutState, block: Block): boolean {
  const ids = new Set(block.members.map((m) => m.itemId));
  return liveSets(state).some((s) => ids.has(s.itemId));
}

// --- Events -------------------------------------------------------------------------------

function logSet(state: WorkoutState, setId: string, now: number): WorkoutState {
  const cursor = state.cursor;
  if (state.phase !== "lift" || cursor === null || state.sets[setId]) return state;
  const block = state.blocks[cursor.itemIndex]!;
  const exercise = block.members[cursor.memberIndex]!;
  const planned = plannedSetAt(state.blocks, cursor);
  const logged: LoggedSet = {
    id: setId,
    stepKey: stepKey(planned, cursor.side),
    itemId: exercise.itemId,
    sectionId: block.sectionId,
    slug: exercise.slug,
    setIndex: planned.index,
    kind: planned.kind,
    side: cursor.side,
    ...planned.values,
    pain: null,
    note: null,
    restTakenS: null,
    startedAt: Math.min(state.liftStartedAt ?? now, now),
    completedAt: now,
    updatedAt: now,
    removed: false,
  };
  const next = settle(
    { ...state, lastSetId: setId, sets: { ...state.sets, [setId]: logged } },
    now,
  );
  if (next.status === "finished") return next;
  const restS = restAfter(state.blocks, cursor, next.sets);
  if (restS > 0) {
    return {
      ...next,
      phase: "rest",
      restStartedAt: now,
      restEndsAt: now + restS * 1000,
      restSetId: setId,
    };
  }
  return { ...next, phase: "lift", liftStartedAt: now };
}

/** The rest is over: its time goes to the set it belongs to, unless that set was removed. */
function endRest(state: WorkoutState, now: number): WorkoutState {
  if (state.phase !== "rest") return state;
  return { ...writeRest(state, now), ...NO_REST, phase: "lift", liftStartedAt: now };
}

function adjust(state: WorkoutState, field: AdjustField, value: string | number | null) {
  const cursor = state.cursor;
  if (cursor === null) return state;
  return {
    ...state,
    blocks: mapBlock(state, cursor.itemIndex, (block) => ({
      ...block,
      members: block.members.map((m, mi) =>
        mi !== cursor.memberIndex
          ? m
          : {
              ...m,
              sets: m.sets.map((s, si) =>
                si === cursor.setIndex
                  ? { ...s, values: { ...s.values, [field]: value }, adjusted: true }
                  : s,
              ),
            },
      ),
    })),
  };
}

/** The prefilled figures of a set of the planned exercise not done yet. */
function prefillFor(set: PlannedSet, item: PreparedItem | undefined): SetValues {
  if (set.kind === "warmup") {
    const warmup = item?.warmups[set.index];
    const reps = warmup?.reps ?? null;
    return { kg: warmup?.kg ?? null, reps, duration_s: null, distance_m: null };
  }
  return plannedValues(set.target, set.index, set.planWeightKg, item);
}

/**
 * Today's suggestion or last time fills this set (Prefill 1 and 2): nothing here changes it.
 * With no history the server still sends a suggestion, reason "no_history": that is only the
 * plan's figures again (Prefill 4), so the set before in this workout comes first.
 */
function fromHistory(set: PlannedSet, item: PreparedItem | undefined): boolean {
  if (set.added || !item) return false;
  const last = item.last?.sets ?? [];
  const suggested = item.suggestion.reason !== "no_history" && item.suggestion.sets.length > 0;
  return suggested || last.some((s) => s.set_index === set.index);
}

/**
 * Prefill 3: the previous working set of this exercise logged in this workout on the side the
 * set starts with, the highest position before the set's. `logged` is the member's live working
 * sets of the exercise now in place, oldest first (so of two at one position, the newer wins).
 */
function previousLogged(set: PlannedSet, logged: LoggedSet[]): LoggedSet | undefined {
  const side = set.sides[0] ?? null;
  let previous: LoggedSet | undefined;
  for (const s of logged) {
    if (s.side !== side || s.setIndex >= set.index) continue;
    if (!previous || s.setIndex >= previous.setIndex) previous = s;
  }
  return previous;
}

/**
 * The previous set's figures over `base`, for the fields this set's target has (`base` has the
 * others empty), so a timed set never takes empty seconds from a set counted in reps.
 */
function carried(previous: LoggedSet, base: SetValues): SetValues {
  const field = <K extends "reps" | "duration_s" | "distance_m">(key: K) =>
    base[key] === null ? null : (previous[key] ?? base[key]);
  return {
    kg: previous.kg,
    reps: field("reps"),
    duration_s: field("duration_s"),
    distance_m: field("distance_m"),
  };
}

const sameValues = (a: SetValues, b: SetValues) =>
  a.kg === b.kg &&
  a.reps === b.reps &&
  a.duration_s === b.duration_s &&
  a.distance_m === b.distance_m;

/** The figures of a set of an exercise swapped in or added (the order is at the top). */
function broughtValues(
  set: PlannedSet,
  exercise: ListedExercise | undefined,
  logged: LoggedSet[],
): SetValues {
  const base = firstValues(exercise, set.target, set.index, set.planWeightKg ?? undefined);
  const hasLast = lastAt(exercise?.done?.last?.sets ?? [], set.index, null) !== undefined;
  if (set.planWeightKg === null && hasLast) return base;
  const previous = previousLogged(set, logged);
  return previous ? carried(previous, base) : base;
}

function carryMember(state: WorkoutState, m: Member, live: LoggedSet[], done: Set<string>) {
  const item = state.prepared.items[m.preparedIndex];
  const brought = isBrought(m);
  const exercise = brought ? state.exercises[m.slug] : undefined;
  const logged = live.filter(
    (s) => s.itemId === m.itemId && s.slug === m.slug && s.kind === "working",
  );
  const others = live.filter((s) => s.itemId === m.itemId && s.slug !== m.slug);
  const sets: PlannedSet[] = [];
  for (const set of m.sets) {
    if (
      set.kind !== "working" ||
      set.adjusted ||
      isLogged(set, done) ||
      (!brought && fromHistory(set, item))
    ) {
      sets.push(set);
      continue;
    }
    if (brought) {
      const values = broughtValues(set, exercise, logged);
      sets.push(sameValues(values, set.values) ? set : { ...set, values });
      continue;
    }
    // An added set was copied from the set before it: without a logged set, that is its base.
    // There always is one: ADD_SET copies a working set and REMOVE_SET takes only the last.
    // Those done with another exercise, before a swap back, are no base.
    const before = sets.findLast((s) => s.kind === "working" && !others.some(isOfSet(s)));
    const base = set.added && before ? before.values : prefillFor(set, item);
    const previous = previousLogged(set, logged);
    const values = previous ? carried(previous, base) : base;
    sets.push(sameValues(values, set.values) ? set : { ...set, values });
  }
  return sets.every((s, i) => s === m.sets[i]) ? m : { ...m, sets };
}

/**
 * Refill the working sets not started yet from the sets logged before them (the Prefill order at
 * the top). Pure and idempotent; returns the same state when nothing changes. `reduce` runs it
 * after every event on purpose, rather than listing the events that matter: at workout sizes
 * (tens of sets) it costs nothing. A workout built or loaded outside `reduce` runs it too.
 */
export function carryForward(state: WorkoutState): WorkoutState {
  const live = liveSets(state);
  const done = doneKeys(state.sets);
  const blocks = state.blocks.map((block) => {
    const members = block.members.map((m) => carryMember(state, m, live, done));
    return members.every((m, i) => m === block.members[i]) ? block : { ...block, members };
  });
  return blocks.every((b, i) => b === state.blocks[i]) ? state : { ...state, blocks };
}

export const isWarmup = (set: PlannedSet) => set.kind === "warmup";

/** The side the plan starts with, for an item done on both sides. */
export function startSideOf({ prepared }: WorkoutState, itemId: string): Side {
  const sections = prepared.session_template.workout.sections ?? [];
  const item = sections.flatMap((s) => s.items ?? []).find((i) => i.id === itemId);
  return (item?.type === "exercise" ? item.start_side : null) ?? "right";
}

/** The working sets of a member with nothing logged: what another exercise would take. */
export function openSets(state: WorkoutState, member: Member): PlannedSet[] {
  const done = doneKeys(state.sets);
  return member.sets.filter((set) => !isWarmup(set) && !isLogged(set, done));
}

/** A set with one side logged is done when another exercise comes: its other side goes. */
function onlyLoggedSide(set: PlannedSet, done: Set<string>): PlannedSet {
  const logged = set.sides.filter((side) => done.has(stepKey(set, side)));
  if (logged.length !== 1 || set.sides.length === 1) return set;
  return { ...set, sides: logged, planSide: logged[0]! };
}

/** Warm-ups of an exercise that comes in: their reps stay, the weight is typed; none without one. */
export function broughtWarmups(warmups: PlannedSet[], measure: string): PlannedSet[] {
  if (measure !== "weight_reps") return [];
  return warmups.map((set) => ({
    ...set,
    planWeightKg: null,
    values: { ...set.values, kg: null, reps: set.target.kind === "reps" ? set.target.min : null },
    adjusted: false,
  }));
}

/** Numbered on from the set before, so that each number is there once; the started ones keep theirs. */
function numbered(sets: PlannedSet[], started: (set: PlannedSet) => boolean): PlannedSet[] {
  let next = 0;
  return sets.map((set) => {
    const index = started(set) ? set.index : next;
    next = index + 1;
    return index === set.index ? set : { ...set, index };
  });
}

/** What a set aims at once an exercise measured this way does it: the plan's own if that fits. */
function targetNow(measure: string, set: PlannedSet, own: Target | undefined): Target {
  return own && targetFor(measure, own) === own ? own : targetFor(measure, set.target);
}

/** Whether anything logged for this member was done with another exercise than the plan's. */
const doneByOther = (state: WorkoutState, m: Member) =>
  liveSets(state).some((s) => s.itemId === m.itemId && s.slug !== m.plannedSlug);

/** The member's sets once another exercise does those not started. */
function setsFor(state: WorkoutState, m: Member, { exercise, eachSide, kg }: SwapChoice) {
  const done = doneKeys(state.sets);
  const started = (set: PlannedSet) => isLogged(set, done);
  const startSide = startSideOf(state, m.itemId);
  const withSide = (set: PlannedSet, planSide: PlanSide): PlannedSet => ({
    ...set,
    planSide,
    sides: sidesFor(planSide, startSide),
  });
  const planned = new Map((m.before ?? []).map((set) => [set.key, set.target]));
  const forIt = (set: PlannedSet): PlannedSet => {
    return {
      ...set,
      target: targetNow(exercise.measure, set, planned.get(set.key)),
      planWeightKg: kg ?? null,
      adjusted: false, // a change the user made was for the other exercise
    };
  };
  // A second swap starts from the plan's sets again, or what the first dropped would stay away:
  // the warm-ups always, the working sets as long as the first exercise did none of them.
  const mine = new Map(m.sets.map((set) => [set.key, set]));
  const fromPlan = (m.before ?? m.sets).map((set) =>
    started(set) ? (mine.get(set.key) ?? set) : set,
  );
  const working = (doneByOther(state, m) ? m.sets : fromPlan).filter((set) => !isWarmup(set));
  const open = convertSides(
    working.filter((set) => !started(set)),
    (set) => set.planSide,
    withSide,
    eachSide,
  );
  const kept = new Map(open.map((set) => [set.key, forIt(set)]));
  const lastStarted = working.findLastIndex(started);
  const next = working.flatMap((set, i) => {
    if (started(set)) return [onlyLoggedSide(set, done)];
    // One taken out before a logged set keeps its place, or the logged ones would lose theirs.
    return kept.get(set.key) ?? (i < lastStarted ? forIt(withSide(set, null)) : []);
  });
  return [
    ...fromPlan.filter(isWarmup).flatMap((set) => (started(set) ? set : broughtWarmups([set], exercise.measure))),
    ...numbered(next, started),
  ];
}

/** The member's sets as the plan has them; none for an exercise added. */
function setsInPlan(state: WorkoutState, m: Member): PlannedSet[] {
  const all = buildBlocks(state.prepared).flatMap((block) => block.members);
  return all.find(({ itemId }) => itemId === m.itemId)?.sets ?? [];
}

/** What the plan has for this member now, for a swap of an older version, which kept no copy. */
function planSets(state: WorkoutState, m: Member): PlannedSet[] {
  const plan = setsInPlan(state, m);
  const now = new Set(m.sets.map((set) => set.key));
  const known = new Set(plan.map((set) => set.key));
  return [...plan.filter((set) => now.has(set.key)), ...m.sets.filter((set) => !known.has(set.key))];
}

/** The member with the plan's exercise again: the sets not started are as they were before. */
function backToPlan(state: WorkoutState, m: Member): Member {
  const done = doneKeys(state.sets);
  const started = (set: PlannedSet) => isLogged(set, done);
  const item = state.prepared.items[m.preparedIndex];
  const again = (set: PlannedSet): PlannedSet =>
    started(set) ? set : { ...set, values: prefillFor(set, item), adjusted: false };
  const before = m.before ?? planSets(state, m);
  const facts = {
    slug: m.plannedSlug,
    name: item?.exercise?.name ?? readableSlug(m.plannedSlug),
    measure: item?.exercise?.measure ?? "weight_reps",
    eachSide: null,
    typedKg: null,
    before: null,
  };
  // Nothing done with another exercise: as if it had never come, also a set half done.
  if (!doneByOther(state, m)) {
    const working = numbered(before.filter((set) => !isWarmup(set)), started);
    return { ...m, ...facts, sets: [...before.filter(isWarmup), ...working].map(again) };
  }
  const own = new Map(before.map((set) => [set.key, set]));
  const working = m.sets.filter((set) => !isWarmup(set));
  const head = working
    .slice(0, working.findLastIndex(started) + 1)
    .map((set) =>
      started(set)
        ? onlyLoggedSide(set, done)
        : { ...(own.get(set.key) ?? set), index: set.index },
    );
  const there = new Set(head.map((set) => set.key));
  const rest = before.filter((set) => !isWarmup(set) && !there.has(set.key));
  const warm = new Map(m.sets.filter(isWarmup).map((set) => [set.key, set]));
  const warmups = before.filter(isWarmup).map((set) => {
    const now = warm.get(set.key);
    return now && started(now) ? now : set;
  });
  return {
    ...m,
    ...facts,
    sets: [...warmups, ...numbered([...head, ...rest], started)].map(again),
  };
}

/**
 * Another exercise for one member: of a superset only that one. The planned one itself goes back to
 * the plan. An added exercise has no plan to go back to: the new one takes its place for good.
 */
function swapped(state: WorkoutState, itemId: string, to: SwapChoice): WorkoutState {
  const index = state.blocks.findIndex((b) => b.members.some((m) => m.itemId === itemId));
  const block = state.blocks[index];
  const member = block?.members.find((m) => m.itemId === itemId);
  if (!block || !member) return state;
  const { slug, name, measure } = to.exercise;
  const added = addedBlocks(state).includes(block);
  const back = !added && slug === member.plannedSlug;
  if (back && !isBrought(member)) return state;
  // The same again (a second tap): what is half done with it stays half done.
  const same = member.slug === slug && member.eachSide === to.eachSide;
  if (!back && same && member.typedKg === (to.kg ?? null)) return state;
  const instead: Member = back
    ? backToPlan(state, member)
    : {
        ...member,
        plannedSlug: added ? slug : member.plannedSlug,
        slug,
        name,
        measure,
        eachSide: to.eachSide,
        typedKg: to.kg ?? null,
        before: added ? null : (member.before ?? (isBrought(member) ? planSets(state, member) : member.sets)),
        sets: setsFor(state, member, to),
      };
  const others = state.plannedChanges.filter((c) => !(c.type === "swap" && c.itemId === itemId));
  const change: PlannedChange[] =
    back || added ? [] : [{ type: "swap", itemId, from: member.plannedSlug, to: slug }];
  return {
    ...state,
    blocks: mapBlock(state, index, (b) => ({
      ...b,
      members: b.members.map((m) => (m === member ? instead : m)),
    })),
    exercises: back ? state.exercises : { ...state.exercises, [slug]: to.exercise },
    plannedChanges: [...others, ...change],
  };
}

/** The sets this swap would give the new exercise: what its check says. */
export function setsAfterSwap(state: WorkoutState, itemId: string, to: SwapChoice): PlannedSet[] {
  const after = swapped(state, itemId, to);
  const member = memberOf(carryForward(after), itemId); // with the figures Lift will show
  return member ? openSets(after, member) : [];
}

/** An exercise at the end of the workout, with what the plan editor gives a new one. */
function withExercise(
  state: WorkoutState,
  itemId: string,
  choice: SwapChoice,
  count: number,
): WorkoutState {
  if (state.blocks.some((b) => b.id === itemId || b.members.some((m) => m.itemId === itemId)))
    return state;
  const { exercise, eachSide, kg } = choice;
  const planSide: PlanSide = eachSide ? "each" : null;
  const target = targetFor(exercise.measure, NEW_TARGET);
  const sets = Array.from({ length: Math.min(MAX_GROUP_ROUNDS, Math.max(1, count)) }, (_, i) => ({
    key: addedSetKey(itemId, i),
    prescriptionId: null,
    added: true,
    kind: "working" as const,
    index: i,
    sides: sidesFor(planSide, "right"),
    planSide,
    restS: NEW_REST_S,
    target,
    planWeightKg: kg ?? null,
    values: firstValues(exercise, target, i, kg),
    adjusted: false,
  }));
  const block: Block = {
    id: itemId,
    sectionId: state.prepared.session_template.workout.sections?.at(-1)?.id ?? "",
    group: null,
    members: [
      {
        itemId,
        plannedSlug: exercise.slug,
        slug: exercise.slug,
        name: exercise.name,
        measure: exercise.measure,
        preparedIndex: -1,
        sets,
        skipped: null,
        eachSide,
        typedKg: kg ?? null,
        before: null,
      },
    ],
  };
  return {
    ...state,
    blocks: [...state.blocks, block],
    exercises: { ...state.exercises, [exercise.slug]: exercise },
  };
}

/** A change to what is to do: on to the next step, or the end. The same state: nothing changed. */
function movedOn(before: WorkoutState, changed: WorkoutState, now: number): WorkoutState {
  if (changed === before) return before;
  return touchSession(liftAgainIfMoved(before, settle(changed, now), now), now);
}

/**
 * The workout with these changes, without moving on or finishing: for the sheet's rows and times.
 * An exercise with every set logged is not left out, and one added and turned off is not there.
 */
export function withAdjustments(
  state: WorkoutState,
  { off, swaps, added }: Adjustments,
): WorkoutState {
  const out = new Set(off);
  let next = state;
  for (const [itemId, to] of Object.entries(swaps)) next = swapped(next, itemId, to);
  for (const { itemId, choice, sets } of added) {
    if (!out.has(itemId)) next = withExercise(next, itemId, choice, sets);
  }
  const done = doneKeys(next.sets);
  const leaves = (m: Member) => out.has(m.itemId) && !m.sets.every((set) => isComplete(set, done));
  if (next.blocks.every((b) => b.members.every((m) => leaves(m) === (m.skipped !== null)))) {
    return next;
  }
  const blocks = next.blocks.map((block) => ({
    ...block,
    members: block.members.map((m) => ({
      ...m,
      // One not reached before Finish stays that: it was not left out by the user.
      skipped: leaves(m) ? (m.skipped ?? ("user" as const)) : null,
    })),
  }));
  return { ...next, blocks };
}

/** The blocks with one member skipped, or brought back (null). */
function withSkipped(blocks: Block[], itemId: string, skipped: Member["skipped"]): Block[] {
  return blocks.map((block) =>
    block.members.some((m) => m.itemId === itemId)
      ? {
          ...block,
          members: block.members.map((m) => (m.itemId === itemId ? { ...m, skipped } : m)),
        }
      : block,
  );
}

const memberOf = (state: WorkoutState, itemId: string | undefined) =>
  state.blocks.flatMap((b) => b.members).find((m) => m.itemId === itemId);

/**
 * After a skip while lifting: the rest of a round that had only the skipped exercise left, counted
 * from the last set logged in it. None before a set of the round is logged, when a later round of
 * the same block does not come next, or when that rest was taken already or would be over.
 */
function restOfRound(before: WorkoutState, after: WorkoutState, now: number): WorkoutState {
  const from = before.cursor;
  const to = after.cursor;
  if (before.phase !== "lift" || after.phase !== "lift" || !from || !to) return after;
  const block = after.blocks[from.itemIndex]!;
  if (!block.group || to.itemIndex !== from.itemIndex || to.setIndex <= from.setIndex) return after;
  const round = new Set(
    block.members.flatMap((m) => {
      const set = m.sets[from.setIndex];
      return set ? [null, ...set.sides].map((side) => stepKey(set, side)) : [];
    }),
  );
  const last = liveSets(after)
    .filter((set) => set.stepKey !== null && round.has(set.stepKey))
    .reduce<LoggedSet | null>((a, b) => (a && a.completedAt > b.completedAt ? a : b), null);
  if (!last || last.restTakenS !== null) return after;
  const restEndsAt = last.completedAt + block.group.restAfterRoundS * 1000;
  if (restEndsAt <= now) return after;
  return {
    ...after,
    phase: "rest",
    restStartedAt: last.completedAt,
    restEndsAt,
    restSetId: last.id,
  };
}

/** Whether the running rest is no longer due: more of its round comes next. */
function roundGoesOn(state: WorkoutState): boolean {
  const rested = state.phase === "rest" && state.restSetId ? state.sets[state.restSetId] : null;
  const to = state.cursor;
  if (!rested || !to) return false;
  const block = state.blocks[to.itemIndex]!;
  const memberIndex = block.members.findIndex((m) => m.itemId === rested.itemId);
  const set = block.members[memberIndex]?.sets[to.setIndex];
  if (!block.group || !set) return false;
  if (![null, ...set.sides].some((side) => stepKey(set, side) === rested.stepKey)) return false;
  return restAfter(state.blocks, { ...to, memberIndex, side: rested.side }, state.sets) === 0;
}

/** Bring back a skipped exercise (also one left unlogged by finishing early). */
function unskipItem(state: WorkoutState, itemId: string, now: number): WorkoutState {
  if (!memberOf(state, itemId)?.skipped) return state;
  const blocks = withSkipped(state.blocks, itemId, null);
  // With every set already logged there is nothing to go back to: only the mark goes.
  if (findCursor(blocks, state.sets) === null) return touchSession({ ...state, blocks }, now);
  const back = settle({ ...reopen(state, now), blocks }, now);
  // Brought back into the round that rests: it is on Lift at once, and no rest was taken.
  if (roundGoesOn(back)) return { ...back, ...NO_REST, phase: "lift", liftStartedAt: now };
  return liftAgainIfMoved(state, back, now);
}

/** Skip one exercise; of a superset only that one. Its logged sets stay. */
function skipItem(state: WorkoutState, itemId: string | undefined, now: number): WorkoutState {
  const member = itemId ? memberOf(state, itemId) : currentMember(state);
  if (!member || member.skipped) return state;
  const blocks = withSkipped(state.blocks, member.itemId, "user");
  const skipped = settle({ ...state, blocks }, now);
  return restOfRound(state, liftAgainIfMoved(state, skipped, now), now);
}

/** Where the block with this id is; without an id the one the user is on. */
function blockIndex(state: WorkoutState, blockId: string | undefined): number {
  return blockId === undefined
    ? currentBlockIndex(state)
    : state.blocks.findIndex((b) => b.id === blockId);
}

const workingSetsOf = (m: Member) => m.sets.filter((s) => s.kind === "working");

/**
 * Whether one more set (a superset: one more round) can go to this block. Not to one that is
 * skipped: it is brought back first. A group's rounds are capped by the plan format; a longer
 * one could never be synced.
 */
export function canAddSet(state: WorkoutState, blockId: string): boolean {
  const block = state.blocks.find((b) => b.id === blockId);
  if (!block || isOut(block)) return false;
  if (block.group && block.members[0]!.sets.length >= MAX_GROUP_ROUNDS) return false;
  return block.members.some((m) => workingSetsOf(m).length > 0);
}

const isOfSet = (set: PlannedSet) => (s: LoggedSet) => s.stepKey?.startsWith(`${set.key}|`) ?? false;

/**
 * A set with nothing logged as the exercise now in its place does it: its sides, target, weight and
 * figures. `other`: it was last done, or made, for another exercise, whose figures go in any case.
 */
function asNow(state: WorkoutState, m: Member, set: PlannedSet, other: boolean): PlannedSet {
  const plan = (m.before ?? setsInPlan(state, m)).filter((s) => !isWarmup(s));
  const own = plan.find((s) => s.key === set.key);
  let fit: PlannedSet;
  if (isBrought(m)) {
    // A swap of an older version (null) kept the sides. Its own set with both keeps both: after
    // two swaps it may have them where the plan has one.
    const both = !other && set.planSide === "each";
    const oneSided = both ? "each" : (own?.planSide ?? "each");
    const planSide: PlanSide =
      m.eachSide === null ? set.planSide : m.eachSide ? oneSided : null;
    fit = {
      ...set,
      planSide,
      sides: sidesFor(planSide, startSideOf(state, m.itemId)),
      target: targetNow(m.measure, set, own?.target),
      planWeightKg: m.typedKg,
    };
  } else {
    const model = own ?? (other ? plan.at(-1) : undefined);
    if (!model) return set;
    const { planSide, sides, target, planWeightKg } = model;
    fit = { ...set, planSide, sides, target, planWeightKg };
  }
  const same =
    fit.planSide === set.planSide &&
    fit.sides.length === set.sides.length &&
    fit.planWeightKg === set.planWeightKg &&
    JSON.stringify(fit.target) === JSON.stringify(set.target);
  if (same && !other) return set;
  const values = isBrought(m)
    ? firstValues(state.exercises[m.slug], fit.target, fit.index, m.typedKg ?? undefined)
    : prefillFor(fit, state.prepared.items[m.preparedIndex]);
  return { ...fit, values, adjusted: false };
}

/**
 * The place of a warm-up another exercise did, once that is taken out or put back: free, it is a
 * warm-up of the exercise now there, which has none if it is done in time or distance.
 */
function warmupPlaces(state: WorkoutState, m: Member, logged: LoggedSet): PlannedSet[] {
  const live = liveSets(state);
  const plan = (m.before ?? setsInPlan(state, m)).filter(isWarmup);
  const warmups = m.sets.filter(isWarmup);
  if (live.some((s) => s.id === logged.id)) {
    // Put back: its place may have gone.
    const here = new Set(warmups.map((set) => set.key));
    const all = plan.filter((set) => here.has(set.key) || isOfSet(set)(logged));
    if (all.length <= warmups.length) return m.sets;
    const now = new Map(warmups.map((set) => [set.key, set]));
    return [...all.map((set) => now.get(set.key) ?? set), ...workingSetsOf(m)];
  }
  if (logged.slug === m.slug) return m.sets;
  return m.sets.flatMap((set) => {
    if (!isWarmup(set) || !isOfSet(set)(logged)) return [set];
    return isBrought(m)
      ? broughtWarmups([set], m.measure)
      : (plan.find((own) => own.key === set.key) ?? set);
  });
}

/**
 * A logged set was taken out, or put back. With nothing more logged of it, its place is one for the
 * exercise now there. Else, if another exercise did it, it has the sides that are logged and no more.
 */
function placeOf(state: WorkoutState, logged: LoggedSet): WorkoutState {
  const index = state.blocks.findIndex((b) => b.members.some((m) => m.itemId === logged.itemId));
  const m = memberOf(state, logged.itemId);
  if (!m) return state;
  const withSets = (sets: PlannedSet[]): WorkoutState => ({
    ...state,
    blocks: mapBlock(state, index, (b) => ({
      ...b,
      members: b.members.map((one) => (one === m ? { ...m, sets } : one)),
    })),
  });
  if (logged.kind === "warmup") return withSets(warmupPlaces(state, m, logged));
  const set = m.sets.find((s) => !isWarmup(s) && isOfSet(s)(logged));
  if (!set) return state;
  const other = logged.slug !== m.slug;
  const there = liveSets(state).filter(isOfSet(set));
  let now = set;
  if (there.length === 0) {
    now = asNow(state, m, set, other);
  } else if (other || !there.every((s) => stepsOf(set).includes(s.stepKey!))) {
    const both = sidesFor("each", startSideOf(state, m.itemId));
    const sides = both.filter((side) => there.some((s) => s.side === side));
    now = { ...set, sides, planSide: sides.length > 1 ? "each" : (sides[0] ?? null) };
  }
  if (now === set) return state;
  return withSets(m.sets.map((s) => (s === set ? now : s)));
}

/** What swapping back returns to follows the sets added and taken away meanwhile. */
export function oneMore(before: PlannedSet[] | null, { key, added, prescriptionId }: PlannedSet) {
  const last = before?.at(-1);
  if (!before || !last || isWarmup(last)) return before;
  return [...before, { ...last, key, added, prescriptionId, index: last.index + 1, adjusted: false }];
}

function addSet(
  state: WorkoutState,
  setKey: string,
  blockId: string | undefined,
  now: number,
): WorkoutState {
  const index = blockIndex(state, blockId);
  const block = state.blocks[index];
  // Nothing to add, or to copy: a finished workout stays finished.
  if (!block || !canAddSet(state, block.id)) return state;
  const members = block.members.map((m, mi) => {
    const working = workingSetsOf(m);
    const model = working[working.length - 1];
    if (!model) return m;
    const key = block.group ? `${setKey}:${mi}` : setKey;
    // The last set may have been logged with the exercise before a swap: no model for this one.
    const other = liveSets(state).some((s) => s.slug !== m.slug && isOfSet(model)(s));
    const copy = {
      ...(other ? asNow(state, m, model, true) : model),
      key,
      prescriptionId: null,
      added: true,
      index: Math.max(...working.map((s) => s.index)) + 1,
      adjusted: false,
    };
    return { ...m, sets: [...m.sets, copy], before: oneMore(m.before, copy) };
  });
  return touchSession(
    settle(
      {
        ...reopen(state, now),
        blocks: mapBlock(state, index, (b) => ({ ...b, members })),
        plannedChanges: [...state.plannedChanges, { type: "add_set", itemId: block.id }],
      },
      now,
    ),
    now,
  );
}

/**
 * What taking away the last set of a block (a group: the last round) would do now: "remove" it;
 * "skip" the exercise when it is the only one; null when any of it is logged. An earlier set taken
 * out again changes nothing about that: removing from the middle would shift the numbers of sets
 * already sent.
 */
function lastSetOf(state: WorkoutState, block: Block): "remove" | "skip" | null {
  const done = doneKeys(state.sets);
  const working = block.members.map(workingSetsOf);
  if (working.some((sets) => sets.length === 0 || isLogged(sets.at(-1)!, done))) return null;
  return working.every((sets) => sets.length > 1) ? "remove" : "skip";
}

/** What − Set does now, for the set on screen; null: it is off. */
export function lastSetAction(state: WorkoutState): "remove" | "skip" | null {
  if (!state.cursor || plannedSetAt(state.blocks, state.cursor).kind === "warmup") return null;
  return lastSetOf(state, state.blocks[state.cursor.itemIndex]!);
}

function removeSet(state: WorkoutState, blockId: string | undefined, now: number): WorkoutState {
  const index = blockIndex(state, blockId);
  const block = state.blocks[index];
  if (!block || lastSetOf(state, block) !== "remove") return state;
  const removed = settle(
    {
      ...state,
      blocks: mapBlock(state, index, (b) => ({
        ...b,
        members: b.members.map((m) => ({
          ...m,
          sets: m.sets.slice(0, -1),
          before: m.before && m.before.filter((set) => set.key !== m.sets.at(-1)!.key),
        })),
      })),
      plannedChanges: [...state.plannedChanges, { type: "remove_set", itemId: block.id }],
    },
    now,
  );
  return touchSession(liftAgainIfMoved(state, removed, now), now);
}

/**
 * Undo of REMOVE_SET: the sets go back to the end, numbered on (another may have been added
 * since). A finished workout goes on again. Refused if they are there already.
 */
function putBackSet(
  state: WorkoutState,
  blockId: string,
  sets: PlannedSet[],
  now: number,
): WorkoutState {
  const index = blockIndex(state, blockId);
  const block = state.blocks[index];
  if (!block || sets.length !== block.members.length || !canAddSet(state, blockId)) return state;
  const there = new Set(block.members.flatMap((m) => m.sets.map((s) => s.key)));
  if (sets.some((set) => there.has(set.key))) return state;
  const undone = state.plannedChanges.findLastIndex(
    (c) => c.type === "remove_set" && c.itemId === blockId,
  );
  const back = settle(
    {
      ...reopen(state, now),
      blocks: mapBlock(state, index, (b) => ({
        ...b,
        members: b.members.map((m, mi) => ({
          ...m,
          // Another exercise may have come meanwhile.
          sets: [
            ...m.sets,
            asNow(state, m, { ...sets[mi]!, index: workingSetsOf(m).length }, isBrought(m)),
          ],
          before: oneMore(m.before, sets[mi]!),
        })),
      })),
      plannedChanges: state.plannedChanges.filter((_, i) => i !== undone),
    },
    now,
  );
  return touchSession(liftAgainIfMoved(state, back, now), now);
}

function moveItem(state: WorkoutState, itemId: string, toIndex: number, now: number): WorkoutState {
  const from = state.blocks.findIndex((b) => b.id === itemId);
  const block = state.blocks[from];
  if (
    !block ||
    isStarted(state, block) ||
    toIndex < 0 ||
    toIndex >= state.blocks.length ||
    from === toIndex
  ) {
    return state;
  }
  const blocks = state.blocks.filter((_, i) => i !== from);
  blocks.splice(toIndex, 0, block);
  return settle(
    {
      ...state,
      blocks,
      plannedChanges: [...state.plannedChanges, { type: "move", itemId, toIndex }],
    },
    now,
  );
}

function finish(state: WorkoutState, now: number): WorkoutState {
  // Nothing logged: nothing to finish. The user brings an exercise back or deletes the workout.
  if (liveSets(state).length === 0) return { ...state, ...NO_REST, phase: "empty" };
  return touchSession(ended(writeRest(state, now), now), now);
}

/** Finished with what is logged; an exercise without a set is left out of it. */
function ended(state: WorkoutState, endedAt: number): WorkoutState {
  const started = new Set(liveSets(state).map((s) => s.itemId));
  const blocks = state.blocks.map((b) => ({
    ...b,
    members: b.members.map((m) =>
      m.skipped || started.has(m.itemId) ? m : { ...m, skipped: "unlogged" as const },
    ),
  }));
  return {
    ...state,
    blocks,
    cursor: null,
    phase: "done",
    status: "finished",
    endedAt,
    ...NO_REST,
  };
}

/**
 * The workout was finished on another device, at `endedAt` (null: not known, so at its last set
 * here). Its stamp stays: this phone has changed nothing, so there is nothing to send.
 */
export function endedElsewhere(state: WorkoutState, endedAt: number | null): WorkoutState {
  if (state.status === "finished") return state;
  return ended(state, endedAt ?? liveSets(state).at(-1)?.completedAt ?? state.sessionUpdatedAt);
}

/** "Go on" from "Nothing logged yet": back to the first open exercise. */
function resumeEmpty(state: WorkoutState, now: number): WorkoutState {
  const cursor = findCursor(state.blocks, state.sets);
  if (state.phase !== "empty" || cursor === null) return state;
  return { ...state, cursor, phase: "lift", liftStartedAt: now };
}

const FIGURES: AdjustField[] = ["kg", "reps", "duration_s", "distance_m"];

/** Change a logged set's figures; pain, note and times stay. */
function fixSet(state: WorkoutState, setId: string, values: Partial<SetValues>, now: number) {
  const fixed = Object.fromEntries(
    FIGURES.filter((field) => values[field] !== undefined).map((field) => [field, values[field]]),
  );
  return editSet(state, setId, fixed, now);
}

/** The newest live set, the one pain and notes go to. */
function newestLiveId(state: WorkoutState): string | null {
  return liveSets(state).at(-1)?.id ?? null;
}

/**
 * Take a logged set out. While the workout goes on its step is free again, so the cursor goes
 * back to it; a running rest goes on (it ends as usual, and writes nothing to a removed set).
 */
function removeLogged(state: WorkoutState, setId: string, now: number): WorkoutState {
  const set = state.sets[setId];
  if (!set || set.removed) return state;
  const removed = placeOf(editSet(state, setId, { removed: true }, now), set);
  return liftAgainIfMoved(state, settle({ ...removed, lastSetId: newestLiveId(removed) }, now), now);
}

/** Put a removed set back, unless its step was logged again meanwhile (two sets for one). */
function restoreLogged(state: WorkoutState, setId: string, now: number): WorkoutState {
  const set = state.sets[setId];
  if (!set?.removed || (set.stepKey && doneKeys(state.sets).has(set.stepKey))) return state;
  // Its place was taken by an exercise that is done with other sides.
  const place = memberOf(state, set.itemId)?.sets.find((s) => isOfSet(s)(set));
  const there = place ? liveSets(state).filter(isOfSet(place)) : [];
  if (there.some((s) => (s.side === null) !== (set.side === null))) return state;
  const restored = placeOf(editSet(state, setId, { removed: false }, now), set);
  return liftAgainIfMoved(
    state,
    settle({ ...restored, lastSetId: newestLiveId(restored) }, now),
    now,
  );
}

/**
 * The cursor moved while lifting (a set taken out or put back, an exercise skipped): the lift of
 * the step now shown starts now, so the set logged there does not take its start from the earlier
 * lift.
 */
function liftAgainIfMoved(before: WorkoutState, after: WorkoutState, now: number) {
  if (after.phase !== "lift" || before.phase !== "lift") return after;
  if (sameCursor(before.cursor, after.cursor)) return after;
  return { ...after, liftStartedAt: now };
}

/** Events about one logged set: allowed at any time, also after the workout. */
const SET_EVENTS = new Set<WorkoutEvent["type"]>([
  "SET_PAIN",
  "SET_NOTE",
  "SET_EDIT",
  "SET_REMOVE",
  "SET_RESTORE",
]);
/**
 * What a finished workout and an empty one also take, besides the set events. A finished one
 * remembers that Finish played its reward (spec §4.4), so a reload does not play it again.
 */
const AFTER_FINISH = new Set<WorkoutEvent["type"]>([
  "ADD_SET",
  "PUT_BACK_SET",
  "UNSKIP_ITEM",
  "REWARD_SHOWN",
]);
const WHEN_EMPTY = new Set<WorkoutEvent["type"]>([
  "PUT_BACK_SET",
  "UNSKIP_ITEM",
  "RESUME_EMPTY",
]);

function allowed(state: WorkoutState, type: WorkoutEvent["type"]): boolean {
  if (SET_EVENTS.has(type)) return true;
  if (state.status === "finished") return AFTER_FINISH.has(type);
  if (state.phase === "empty") return WHEN_EMPTY.has(type);
  return true;
}

export function reduce(state: WorkoutState, event: WorkoutEvent, now: number): WorkoutState {
  const next = apply(state, event, now);
  return next === state ? state : carryForward(next);
}

function apply(state: WorkoutState, event: WorkoutEvent, now: number): WorkoutState {
  if (!allowed(state, event.type)) return state;
  switch (event.type) {
    case "START":
      if (state.startedAt !== null) return state;
      return touchSession({ ...state, startedAt: now, liftStartedAt: now }, now);
    case "ADJUST":
      return adjust(state, event.field, event.value);
    case "SET_DONE":
      return logSet(state, event.setId, now);
    case "REST_ADD_30":
      if (state.phase !== "rest" || state.restEndsAt === undefined) return state;
      return { ...state, restEndsAt: state.restEndsAt + REST_ADD_MS };
    case "REST_SKIP":
    case "REST_ELAPSED":
      return endRest(state, now);
    case "SET_PAIN":
      return editSet(state, event.setId, { pain: event.value }, now);
    case "SET_NOTE":
      return editSet(state, event.setId, { note: event.note.trim() || null }, now);
    case "SWAP":
      return movedOn(state, swapped(state, event.itemId, event.to), now);
    case "ADJUST_TODAY": {
      const adjusted = movedOn(state, withAdjustments(state, event.adjustments), now);
      return restOfRound(state, adjusted, now);
    }
    case "SKIP_ITEM":
      return skipItem(state, event.itemId, now);
    case "ADD_SET":
      return addSet(state, event.setKey, event.blockId, now);
    case "REMOVE_SET":
      return removeSet(state, event.blockId, now);
    case "PUT_BACK_SET":
      return putBackSet(state, event.blockId, event.sets, now);
    case "MOVE_ITEM":
      return moveItem(state, event.itemId, event.toIndex, now);
    case "FINISH":
      return finish(state, now);
    case "SET_EDIT":
      return fixSet(state, event.setId, event.values, now);
    case "SET_REMOVE":
      return removeLogged(state, event.setId, now);
    case "SET_RESTORE":
      return restoreLogged(state, event.setId, now);
    case "UNSKIP_ITEM":
      return unskipItem(state, event.itemId, now);
    case "RESUME_EMPTY":
      return resumeEmpty(state, now);
    case "REWARD_SHOWN":
      // Not a change to the workout: the session's stamp stays, so nothing is sent again.
      return state.rewardedSetId === event.setId ? state : { ...state, rewardedSetId: event.setId };
  }
}

// --- Reading the state --------------------------------------------------------------------

/** The sets whose record changed between two states: what has to be persisted. */
export function changedSets(before: WorkoutState, after: WorkoutState): LoggedSet[] {
  return Object.values(after.sets).filter((set) => before.sets[set.id] !== set);
}

export function preparedItemOf(state: WorkoutState, exercise: Member): PreparedItem | undefined {
  return state.prepared.items[exercise.preparedIndex];
}

/** Last time's set at the same position (and side); of a swap, at the same place in its own. */
export function lastTimeFor(
  state: WorkoutState,
  exercise: Member,
  set: PlannedSet,
  side: Side | null,
): LastSet | undefined {
  if (set.kind !== "working") return undefined;
  if (isBrought(exercise)) return lastAt(factsOf(state, exercise.slug).last, set.index, side);
  return sameSet(preparedItemOf(state, exercise)?.last?.sets ?? [], set.index, side);
}

/** Of last time's sets the one at this position, on this side if there is one. */
export function sameSet(last: LastSet[], index: number, side: Side | null): LastSet | undefined {
  const same = last.filter((s) => s.set_index === index);
  return same.find((s) => s.side === side) ?? same[0];
}

export interface StepView {
  cursor: Cursor;
  key: string;
  blockId: string;
  itemId: string;
  slug: string;
  name: string;
  measure: string;
  kind: SetKind;
  /** 1-based among the sets of its kind ("Set 2 of 3", "Warm-up 1 of 2"). */
  number: number;
  count: number;
  side: Side | null;
  /** The other side of this set, when it is done right after this one. */
  nextSide: Side | null;
  target: Target;
  values: SetValues;
  last: LastSet | undefined;
  /** No last time for this lift at all, or none known here. */
  firstTime: boolean;
  /** A warm-up the server sent without a weight (no history, no planned weight): type it. */
  typeWeight: boolean;
  /** Why today's working set is prefilled as it is; undefined for warm-ups and swaps. */
  reason: SuggestionReason | undefined;
  stepKg: string;
  group: Block["group"];
}

export function stepAt(state: WorkoutState, cursor: Cursor): StepView {
  const block = state.blocks[cursor.itemIndex]!;
  const exercise = block.members[cursor.memberIndex]!;
  const set = exercise.sets[cursor.setIndex]!;
  const done = doneKeys(state.sets);
  const brought = isBrought(exercise);
  const facts = brought ? factsOf(state, exercise.slug) : null;
  const after = cursor.side ? set.sides.slice(set.sides.indexOf(cursor.side) + 1) : [];
  return {
    cursor,
    key: stepKey(set, cursor.side),
    blockId: block.id,
    itemId: exercise.itemId,
    slug: exercise.slug,
    name: exercise.name,
    measure: exercise.measure,
    kind: set.kind,
    number: set.index + 1,
    count: exercise.sets.filter((s) => s.kind === set.kind).length,
    side: cursor.side,
    nextSide: after.find((side) => !done.has(stepKey(set, side))) ?? null,
    target: set.target,
    values: set.values,
    last: lastTimeFor(state, exercise, set, cursor.side),
    firstTime: facts ? facts.last.length === 0 : !preparedItemOf(state, exercise)?.last,
    typeWeight: set.kind === "warmup" && set.planWeightKg === null,
    reason:
      set.kind === "working" && !brought
        ? preparedItemOf(state, exercise)?.suggestion.reason
        : undefined,
    stepKg: facts?.stepKg ?? preparedItemOf(state, exercise)?.step_kg ?? "2.500",
    group: block.group,
  };
}

/** What Finish remembers in `rewardedSetId` once it played the reward of this finish. */
export function finishRewardKey(state: WorkoutState): string {
  return `finish:${state.endedAt ?? 0}`;
}

/** The time Finish shows, in seconds: from start to end, at most 24 hours (Review Focus 3). */
export function finishTimeS(state: WorkoutState): number {
  if (state.startedAt === null || state.endedAt === null) return 0;
  const seconds = Math.round((state.endedAt - state.startedAt) / 1000);
  return Math.min(MAX_WORKOUT_S, Math.max(0, seconds));
}

/** What to do now, or null when every set is logged (or the workout is finished). */
export function currentStep(state: WorkoutState): StepView | null {
  return state.cursor ? stepAt(state, state.cursor) : null;
}

/**
 * The exercise (or superset) whose last set was just done, while its rest runs: Rest offers one
 * more set of it. Null in the middle of it, after a warm-up, and where no set can be added.
 */
export function oneMoreBlock(state: WorkoutState): Block | null {
  const rested = state.phase === "rest" && state.restSetId ? state.sets[state.restSetId] : null;
  if (!rested || rested.removed || rested.kind !== "working") return null;
  const index = state.blocks.findIndex((b) => b.members.some((m) => m.itemId === rested.itemId));
  const block = state.blocks[index];
  if (!block || findCursor([block], state.sets) !== null) return null;
  return canAddSet(state, block.id) ? block : null;
}

/** The time of a whole block as it is now, by the server's rule (predict.ts). */
function blockSeconds(state: WorkoutState, block: Block): number {
  const { seconds_per_rep, setup_s } = state.prepared.pace;
  const { group, members } = block;
  const [only] = members;
  const brought = !group && only !== undefined && isBrought(only);
  const sections = state.prepared.session_template.workout.sections ?? [];
  const item = sections.flatMap((s) => s.items ?? []).find((i) => i.id === block.id);
  const own = !brought && item?.type === "exercise" ? item.seconds_per_rep : null;
  const sets = members.flatMap(workingSetsOf);
  const rounds = Math.max(0, ...members.map((m) => m.sets.length));
  const seconds = itemSeconds({
    sets,
    warmups: group ? 0 : members.flatMap((m) => m.sets.filter(isWarmup)).length,
    secondsPerRep: own ?? seconds_per_rep,
    setupS: setup_s,
    pace: brought ? factsOf(state, only.slug).pace : null, // a superset's time is never corrected
  });
  return seconds + (group ? Math.max(0, rounds - 1) * group.restAfterRoundS : 0);
}

/**
 * The predicted time still ahead, from the time per block and the steps left in each. The server's
 * prediction where the plan is followed; what it does not know (a swap, an added exercise, more sets
 * than planned) is worked out here.
 */
export function timeLeftS(state: WorkoutState): number {
  const done = doneKeys(state.sets);
  const plan = new Map(buildBlocks(state.prepared).map((block) => [block.id, block]));
  let total = 0;
  state.blocks.forEach((block, itemIndex) => {
    const steps = [...blockSteps(block, itemIndex)];
    const left = steps.filter(
      (c) =>
        !block.members[c.memberIndex]!.skipped &&
        !done.has(stepKey(plannedSetAt(state.blocks, c), c.side)),
    );
    if (left.length === 0) return;
    const planned = plan.get(block.id);
    const predicted = state.prepared.prediction.by_item[block.id] ?? 0;
    const plannedSteps = planned ? [...blockSteps(planned, itemIndex)].length : 0;
    let seconds = predicted;
    let count = plannedSteps;
    if (!planned || block.members.some(isBrought)) {
      seconds = blockSeconds(state, block);
      count = steps.length;
    } else if (steps.length > plannedSteps) {
      seconds = predicted + blockSeconds(state, block) - blockSeconds(state, planned);
      count = steps.length;
    }
    total += (seconds * left.length) / count;
  });
  return Math.round(total);
}
