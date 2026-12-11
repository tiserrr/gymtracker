// The workout being logged, as a pure reducer: `reduce(state, event, now) -> state`.
//
// Nothing here touches the network, the clock or random ids: `now` is passed in, and events that
// create something (SET_DONE, ADD_SET) carry the new id. That keeps every rule testable as plain
// data in, data out. The screen turns state changes into writes (`changedSets`) and hands them
// to an injected `persist` (Task 15: POST /sync; Task 16: the offline queue).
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
// event it is recomputed as the first step that is not logged yet in a block that is not skipped.
// That makes skipping, adding, removing and moving safe, and a resumed workout lands right.
//
// Rest: after a set, its own `rest_s`; between the two sides of a set, none; inside a group,
// none between members and `rest_after_round_s` after the round's last member. After the last
// step of the whole workout there is no rest: the phase is "done" and the user finishes.
import type { components } from "../../api/schema";
import { MAX_GROUP_ROUNDS } from "../plan/ops";

type Schemas = components["schemas"];
export type PreparedWorkout = Schemas["PreparedWorkout"];
export type PreparedItem = Schemas["PreparedItem"];
export type LastSet = Schemas["LastSetOut"];
export type SuggestionReason = Schemas["Suggestion"]["reason"];
export type Target = Schemas["SetPrescription-Output"]["target"];
export type PlanSide = "each" | "left" | "right" | null;
export type Side = "left" | "right";
export type SetKind = "warmup" | "working";
export type Phase = "lift" | "rest" | "done";

/** Spec §9.4 and the time prediction (WARMUP_REST_S): the pause after a warm-up set. */
export const WARMUP_REST_S = 60;
const REST_ADD_MS = 30_000;
/** The plan document's upper bound for a group's rounds, shared with the plan editor. */
export { MAX_GROUP_ROUNDS };
/** The API's upper bound for `rest_taken_s` (two hours). */
const MAX_REST_S = 7200;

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
}

export interface Block {
  /** The plan item id (an exercise item or a group). */
  id: string;
  sectionId: string;
  group: { kind: "superset" | "circuit"; restAfterRoundS: number } | null;
  members: Member[];
  /** "user": skipped on purpose (offered as a plan change); "unlogged": not done by the finish. */
  skipped: null | "user" | "unlogged";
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
}

/** What the user changed against the plan during the session (offered at the end). */
export type PlannedChange =
  | { type: "skip"; itemId: string }
  | { type: "swap"; itemId: string; from: string; to: string }
  | { type: "add_set"; itemId: string }
  | { type: "remove_set"; itemId: string }
  | { type: "move"; itemId: string; toIndex: number };

export interface WorkoutState {
  sessionId: string;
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
  /** The set logged last: the one a rest belongs to, and the one pain and notes edit. */
  lastSetId: string | null;
  sets: Record<string, LoggedSet>;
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
  | { type: "SWAP"; itemId: string; slug: string }
  | { type: "SKIP_ITEM"; itemId?: string }
  | { type: "ADD_SET"; setKey: string }
  | { type: "REMOVE_SET" }
  | { type: "MOVE_ITEM"; itemId: string; toIndex: number }
  | { type: "FINISH" };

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
    name: item?.exercise?.name ?? slug,
    measure: item?.exercise?.measure ?? "weight_reps",
    preparedIndex,
    sets: sets(item),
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
          })),
        ]);
        blocks.push({
          id: item.id,
          sectionId: section.id,
          group: null,
          members: [exercise],
          skipped: null,
        });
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
            })),
          ),
        );
        blocks.push({
          id: item.id,
          sectionId: section.id,
          group: { kind: item.kind, restAfterRoundS: item.rest_after_round_s },
          members,
          skipped: null,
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
}): WorkoutState {
  const blocks = buildBlocks(args.prepared);
  return {
    sessionId: args.sessionId,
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
    sets: {},
    plannedChanges: [],
    sessionUpdatedAt: 0,
  };
}

// --- Walking ------------------------------------------------------------------------------

export function stepKey(set: PlannedSet, side: Side | null): string {
  return `${set.key}|${side ?? "both"}`;
}

/** Every step of a block, in the order they are done. */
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

function doneKeys(sets: Record<string, LoggedSet>): Set<string> {
  return new Set(Object.values(sets).flatMap((s) => (s.stepKey ? [s.stepKey] : [])));
}

function findCursor(blocks: Block[], sets: Record<string, LoggedSet>): Cursor | null {
  const done = doneKeys(sets);
  for (const [itemIndex, block] of blocks.entries()) {
    if (block.skipped) continue;
    for (const cursor of blockSteps(block, itemIndex)) {
      if (!done.has(stepKey(plannedSetAt(blocks, cursor), cursor.side))) return cursor;
    }
  }
  return null;
}

function restAfter(blocks: Block[], cursor: Cursor): number {
  const block = blocks[cursor.itemIndex]!;
  const set = plannedSetAt(blocks, cursor);
  if (set.sides.length > 1 && cursor.side !== set.sides[set.sides.length - 1]) return 0;
  if (block.group) {
    const laterInRound = block.members
      .slice(cursor.memberIndex + 1)
      .some((m) => m.sets[cursor.setIndex]);
    return laterInRound ? 0 : block.group.restAfterRoundS;
  }
  return set.restS;
}

/** A strictly increasing stamp, so two edits in the same millisecond still order. */
function stamp(previous: number, now: number): number {
  return Math.max(now, previous + 1);
}

/** Recompute the cursor after a change, and the phase that follows from it. */
export function settle(state: WorkoutState, now: number): WorkoutState {
  const cursor = findCursor(state.blocks, state.sets);
  if (cursor === null) {
    return { ...state, cursor, phase: "done", restEndsAt: undefined, restStartedAt: undefined };
  }
  if (state.phase === "done" && state.status === "active") {
    return { ...state, cursor, phase: "lift", liftStartedAt: now };
  }
  return { ...state, cursor };
}

function touchSession(state: WorkoutState, now: number): WorkoutState {
  return { ...state, sessionUpdatedAt: stamp(state.sessionUpdatedAt, now) };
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

function isStarted(state: WorkoutState, block: Block): boolean {
  const ids = new Set(block.members.map((m) => m.itemId));
  return Object.values(state.sets).some((s) => ids.has(s.itemId));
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
  };
  const next = settle(
    { ...state, lastSetId: setId, sets: { ...state.sets, [setId]: logged } },
    now,
  );
  if (next.phase === "done") return next;
  const restS = restAfter(state.blocks, cursor);
  if (restS > 0) {
    return { ...next, phase: "rest", restStartedAt: now, restEndsAt: now + restS * 1000 };
  }
  return { ...next, phase: "lift", liftStartedAt: now };
}

function endRest(state: WorkoutState, now: number): WorkoutState {
  if (state.phase !== "rest") return state;
  const last = state.lastSetId ? state.sets[state.lastSetId] : undefined;
  const rested = last
    ? editSet(
        state,
        last.id,
        {
          restTakenS: Math.min(
            MAX_REST_S,
            Math.max(0, Math.round((now - last.completedAt) / 1000)),
          ),
        },
        now,
      )
    : state;
  return {
    ...rested,
    phase: "lift",
    liftStartedAt: now,
    restEndsAt: undefined,
    restStartedAt: undefined,
  };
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
                si === cursor.setIndex ? { ...s, values: { ...s.values, [field]: value } } : s,
              ),
            },
      ),
    })),
  };
}

/**
 * The prefilled figures of a set not done yet, for the exercise now in its place. The planned
 * exercise gets its suggestion back. A substitute is a different lift: last time's weight
 * means nothing for it (80 kg of bench press is not 80 kg of push-ups), so the weight is left
 * empty and the reps start from the target.
 */
function prefillFor(set: PlannedSet, item: PreparedItem | undefined, planned: boolean): SetValues {
  if (!planned) return plannedValues(set.target, set.index, null, undefined);
  if (set.kind === "warmup") {
    const warmup = item?.warmups[set.index];
    const reps = warmup?.reps ?? null;
    return { kg: warmup?.kg ?? null, reps, duration_s: null, distance_m: null };
  }
  return plannedValues(set.target, set.index, set.planWeightKg, item);
}

function swap(state: WorkoutState, itemId: string, slug: string, now: number): WorkoutState {
  let from: string | null = null;
  const done = doneKeys(state.sets);
  const blocks = state.blocks.map((block) => ({
    ...block,
    members: block.members.map((m) => {
      if (m.itemId !== itemId || m.slug === slug) return m;
      from = m.plannedSlug;
      const item = state.prepared.items[m.preparedIndex];
      const substitute = item?.substitutes.find((s) => s.slug === slug);
      // Logged sets (and a set with one side logged) keep their figures; the rest are
      // prefilled for the exercise now in place.
      const started = (set: PlannedSet) =>
        (set.sides.length ? set.sides : [null]).some((side) => done.has(stepKey(set, side)));
      const planned = slug === m.plannedSlug;
      return {
        ...m,
        slug,
        name: planned ? (item?.exercise?.name ?? slug) : (substitute?.name ?? slug),
        measure: planned
          ? (item?.exercise?.measure ?? m.measure)
          : (substitute?.measure ?? m.measure),
        sets: m.sets.map((set) =>
          started(set) ? set : { ...set, values: prefillFor(set, item, planned) },
        ),
      };
    }),
  }));
  if (from === null) return state;
  const others = state.plannedChanges.filter((c) => !(c.type === "swap" && c.itemId === itemId));
  const change: PlannedChange[] = slug === from ? [] : [{ type: "swap", itemId, from, to: slug }];
  return touchSession({ ...state, blocks, plannedChanges: [...others, ...change] }, now);
}

function skipItem(state: WorkoutState, itemId: string | undefined, now: number): WorkoutState {
  const index = itemId ? state.blocks.findIndex((b) => b.id === itemId) : state.cursor?.itemIndex;
  const block = index === undefined ? undefined : state.blocks[index];
  if (index === undefined || !block || block.skipped) return state;
  return settle(
    {
      ...state,
      blocks: mapBlock(state, index, (b) => ({ ...b, skipped: "user" })),
      plannedChanges: [...state.plannedChanges, { type: "skip", itemId: block.id }],
    },
    now,
  );
}

function addSet(state: WorkoutState, setKey: string, now: number): WorkoutState {
  const index = currentBlockIndex(state);
  const block = state.blocks[index];
  if (!block) return state;
  // A group's rounds are capped by the plan format; a longer one could never be synced.
  if (block.group && block.members[0]!.sets.length >= MAX_GROUP_ROUNDS) return state;
  const members = block.members.map((m, mi) => {
    const working = m.sets.filter((s) => s.kind === "working");
    const model = working[working.length - 1];
    if (!model) return m;
    const key = block.group ? `${setKey}:${mi}` : setKey;
    const copy: PlannedSet = {
      ...model,
      key,
      prescriptionId: null,
      added: true,
      index: working.length,
    };
    return { ...m, sets: [...m.sets, copy] };
  });
  return touchSession(
    settle(
      {
        ...state,
        blocks: mapBlock(state, index, (b) => ({ ...b, members })),
        plannedChanges: [...state.plannedChanges, { type: "add_set", itemId: block.id }],
      },
      now,
    ),
    now,
  );
}

function removeSet(state: WorkoutState, now: number): WorkoutState {
  const index = currentBlockIndex(state);
  const block = state.blocks[index];
  if (!block) return state;
  const done = doneKeys(state.sets);
  const isLogged = (s: PlannedSet) =>
    (s.sides.length ? s.sides : [null]).some((side) => done.has(stepKey(s, side)));
  // The last working set (a group: the last round) goes, if none of it is logged and one stays.
  const lastSets = block.members.map((m) => m.sets[m.sets.length - 1]);
  const removable = block.members.every((m, mi) => {
    const last = lastSets[mi];
    return (
      last?.kind === "working" &&
      !isLogged(last) &&
      m.sets.filter((s) => s.kind === "working").length > 1
    );
  });
  if (!removable) return state;
  return touchSession(
    settle(
      {
        ...state,
        blocks: mapBlock(state, index, (b) => ({
          ...b,
          members: b.members.map((m) => ({ ...m, sets: m.sets.slice(0, -1) })),
        })),
        plannedChanges: [...state.plannedChanges, { type: "remove_set", itemId: block.id }],
      },
      now,
    ),
    now,
  );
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
  const blocks = state.blocks.map((b) =>
    b.skipped || isStarted(state, b) ? b : { ...b, skipped: "unlogged" as const },
  );
  return touchSession(
    {
      ...state,
      blocks,
      cursor: null,
      phase: "done",
      status: "finished",
      endedAt: now,
      restEndsAt: undefined,
      restStartedAt: undefined,
    },
    now,
  );
}

export function reduce(state: WorkoutState, event: WorkoutEvent, now: number): WorkoutState {
  if (state.status === "finished" && event.type !== "SET_PAIN" && event.type !== "SET_NOTE") {
    return state;
  }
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
      return swap(state, event.itemId, event.slug, now);
    case "SKIP_ITEM":
      return skipItem(state, event.itemId, now);
    case "ADD_SET":
      return addSet(state, event.setKey, now);
    case "REMOVE_SET":
      return removeSet(state, now);
    case "MOVE_ITEM":
      return moveItem(state, event.itemId, event.toIndex, now);
    case "FINISH":
      return finish(state, now);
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

/** Last time's set at the same position (and side), unless the exercise was swapped. */
export function lastTimeFor(
  state: WorkoutState,
  exercise: Member,
  set: PlannedSet,
  side: Side | null,
): LastSet | undefined {
  if (set.kind !== "working" || exercise.slug !== exercise.plannedSlug) return undefined;
  const last = preparedItemOf(state, exercise)?.last?.sets ?? [];
  const same = last.filter((s) => s.set_index === set.index);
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
  target: Target;
  values: SetValues;
  last: LastSet | undefined;
  /** Why today's working set is prefilled as it is; undefined for warm-ups and swaps. */
  reason: SuggestionReason | undefined;
  stepKg: string;
  group: Block["group"];
}

export function stepAt(state: WorkoutState, cursor: Cursor): StepView {
  const block = state.blocks[cursor.itemIndex]!;
  const exercise = block.members[cursor.memberIndex]!;
  const set = exercise.sets[cursor.setIndex]!;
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
    target: set.target,
    values: set.values,
    last: lastTimeFor(state, exercise, set, cursor.side),
    reason:
      set.kind === "working" && exercise.slug === exercise.plannedSlug
        ? preparedItemOf(state, exercise)?.suggestion.reason
        : undefined,
    stepKg: preparedItemOf(state, exercise)?.step_kg ?? "2.500",
    group: block.group,
  };
}

/** What to do now, or null when every set is logged (or the workout is finished). */
export function currentStep(state: WorkoutState): StepView | null {
  return state.cursor ? stepAt(state, state.cursor) : null;
}

/** The predicted time still ahead, from the prediction per item and the steps left in each. */
export function timeLeftS(state: WorkoutState): number {
  const done = doneKeys(state.sets);
  let total = 0;
  state.blocks.forEach((block, itemIndex) => {
    if (block.skipped) return;
    const steps = [...blockSteps(block, itemIndex)];
    const left = steps.filter((c) => !done.has(stepKey(plannedSetAt(state.blocks, c), c.side)));
    const predicted = state.prepared.prediction.by_item[block.id] ?? 0;
    if (steps.length) total += (predicted * left.length) / steps.length;
  });
  return Math.round(total);
}

/** The blocks still to come after the current one, for the "Next" layer. */
export function upcomingBlocks(state: WorkoutState): { block: Block; index: number }[] {
  const from = state.cursor ? state.cursor.itemIndex + 1 : state.blocks.length;
  return state.blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block, index }) => index >= from && !block.skipped);
}
