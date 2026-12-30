// What the session changed against the plan, in two forms:
//
// - `performedSnapshot`: the workout as done (swaps, added and removed sets), stored with the
//   session so history shows what was really done.
// - `planOps`: the same changes as plan ops (Task 8's shapes), offered at the end as
//   "Save these changes to your plan?". They go to PATCH /plans/{id} with the session's plan
//   revision as the base, so if the plan changed meanwhile the server answers 409 and nothing
//   is applied.
//
// Only changes that can be said safely become ops:
//   swapped exercise   -> update the item's (or group member's) `exercise`, and of every set its
//                         side, weight and (for another kind of exercise) target; worked out from
//                         the whole plan item, so what was logged before the swap changes nothing
//   added/removed sets -> insert at the end / delete the plan's set; for a group, update `rounds`
//   added exercise     -> insert at the end of the last section, once a set of it is logged
//   moved exercise     -> moves inside its own section, to the order the user did them in
// What was skipped or left out is never offered, nor what was changed about it before: that was
// about today (adjust-today design §9). In a superset this goes for the exercise skipped only.
// Set counts are left out in a deload week: today's workout has fewer sets than the plan, so
// "the plan minus a set" cannot be told apart from the deload. A swap that changes sides or the kind
// of target is not offered then either: today's sets are not the plan's.
import {
  MAX_GROUP_ROUNDS,
  type PlanItem,
  type PlanOp,
  type SetPrescription,
  type Workout,
} from "../plan/ops";
import { convertSides, targetFor } from "./exerciseSwap";
import {
  addedBlocks,
  type Block,
  isBrought,
  liveSets,
  type Member,
  type PlannedSet,
  type PlanSide,
  type Target,
  type WorkoutState,
} from "./workoutMachine";

function blocksById(state: Pick<WorkoutState, "blocks">): Map<string, Block> {
  return new Map(state.blocks.map((b) => [b.id, b]));
}

/** A working set as it is now; its id is the plan's, or its own if it was added. */
const asPrescription = (s: PlannedSet): SetPrescription => ({
  id: s.prescriptionId ?? s.key,
  rest_s: s.restS,
  side: s.planSide,
  target: s.target,
  weight_kg: s.planWeightKg,
});

const working = (m: Member): PlannedSet[] => m.sets.filter((s) => s.kind === "working");

/** The side of a plan set once its exercise is done one side at a time, or not. */
const sideFor = (side: PlanSide, eachSide: boolean): PlanSide => (eachSide ? (side ?? "each") : null);

/** What a swap makes of a set of the plan (null sides: a swap of an older version, which kept them). */
function swappedSet<T extends { side?: PlanSide; target: Target; weight_kg?: string | null }>(
  m: Member,
  set: T,
): { side: PlanSide; target: Target; weight_kg: string | null } {
  const side = set.side ?? null;
  return {
    side: m.eachSide === null ? side : sideFor(side, m.eachSide),
    target: targetFor(m.measure, set.target),
    weight_kg: m.typedKg,
  };
}

/** A group's rounds as performed, within what a plan allows (1 to 20), so it always validates. */
function rounds(block: Block): number {
  return Math.min(MAX_GROUP_ROUNDS, Math.max(1, block.members[0]!.sets.length));
}

function performedItem(item: PlanItem, block: Block | undefined): PlanItem {
  if (!block) return item;
  if (item.type === "exercise") {
    return { ...item, exercise: block.members[0]!.slug, sets: working(block.members[0]!).map(asPrescription) };
  }
  return {
    ...item,
    rounds: rounds(block),
    members: item.members.map((m) => {
      const done = block.members.find((b) => b.itemId === m.id);
      if (!done || !isBrought(done)) return m;
      return { ...m, exercise: done.slug, ...swappedSet(done, m) };
    }),
  };
}

/** An exercise added to this workout, as an item of the plan. */
function addedItem(block: Block): PlanItem {
  const [m] = block.members;
  return {
    type: "exercise",
    id: block.id,
    exercise: m!.slug,
    sets: working(m!).map(asPrescription),
  } as PlanItem;
}

export function performedSnapshot(state: Pick<WorkoutState, "blocks" | "prepared">): Workout {
  const blocks = blocksById(state);
  const workout = state.prepared.session_template.workout;
  const sections = workout.sections ?? [];
  const added = addedBlocks(state).map(addedItem);
  return {
    ...workout,
    sections: sections.map((section, i) => ({
      ...section,
      items: [
        ...(section.items ?? []).map((item) => performedItem(item, blocks.get(item.id))),
        ...(i === sections.length - 1 ? added : []),
      ],
    })),
  };
}

/** One change the offer lists: exactly what the ops express, in words for the dialog. */
export type ExpressedChange =
  | { type: "add_set" | "remove_set" | "move"; itemId: string }
  | { type: "add_exercise"; itemId: string; slug: string }
  /** `sides`: whether it is now done one side at a time; null: as it was. */
  | { type: "swap"; itemId: string; from: string; to: string; sides: "each" | "both" | null };

export interface PlanOffer {
  ops: PlanOp[];
  changes: ExpressedChange[];
}

/** Skipped, or left out before the workout: about today, not about the plan. */
const isLeftOut = (m: Member) => m.skipped === "user";

const sameTarget = (a: Target, b: Target) => JSON.stringify(a) === JSON.stringify(b);

/** The fields of a plan set or group member that a swap changes. */
function changedFields(
  m: Member,
  set: { side?: PlanSide; target: Target; weight_kg?: string | null },
): Record<string, unknown> {
  const now = swappedSet(m, set);
  return {
    ...(now.side !== (set.side ?? null) && { side: now.side }),
    ...(!sameTarget(now.target, set.target) && { target: now.target }),
    ...(now.weight_kg !== (set.weight_kg ?? null) && { weight_kg: now.weight_kg }),
  };
}

/** The sets of the plan that go with the side they were for: those of a swap to both arms. */
function setsWithoutSide(item: PlanItem, m: Member): Set<string> {
  if (item.type !== "exercise" || m.eachSide !== false) return new Set();
  const stay = convertSides(
    item.sets,
    (s) => s.side ?? null,
    (s) => s,
    false,
  );
  const ids = new Set(stay.map((s) => s.id));
  return new Set(item.sets.filter((s) => !ids.has(s.id)).map((s) => s.id));
}

/** A swap as ops; null when it cannot be offered (a deload week, with other sides or targets). */
function swapOffer(item: PlanItem, m: Member, deload: boolean): PlanOffer | null {
  const sets = item.type === "exercise" ? item.sets : item.members.filter((x) => x.id === m.itemId);
  const fields = sets.map((s) => changedFields(m, s));
  const otherSides = fields.some((f) => "side" in f);
  if (deload && (otherSides || fields.some((f) => "target" in f))) return null;
  const gone = setsWithoutSide(item, m);
  const ops: PlanOp[] =
    item.type === "exercise"
      ? [
          { op: "update", id: item.id, fields: { exercise: m.slug } },
          ...sets.flatMap((s, i): PlanOp[] =>
            gone.has(s.id) || Object.keys(fields[i]!).length === 0
              ? []
              : [{ op: "update", id: s.id, fields: fields[i]! }],
          ),
        ]
      : [{ op: "update", id: m.itemId, fields: { exercise: m.slug, ...fields[0] } }];
  const sides = !otherSides ? null : m.eachSide ? "each" : "both";
  const change = { type: "swap", itemId: m.itemId, from: m.plannedSlug, to: m.slug, sides } as const;
  return { ops, changes: [change] };
}

/** The set as added to the plan: of a swapped exercise, as that is done, also if logged before. */
function addedSet(m: Member, s: PlannedSet): SetPrescription {
  const set = asPrescription(s);
  if (!isBrought(m)) return set;
  const side = m.before?.find((b) => b.key === s.key)?.planSide ?? s.planSide;
  return { ...set, ...swappedSet(m, { ...set, side }) };
}

function itemOps(item: PlanItem, block: Block, deload: boolean): PlanOffer {
  const ops: PlanOp[] = [];
  const changes: ExpressedChange[] = [];
  for (const m of block.members) {
    if (!isBrought(m) || isLeftOut(m)) continue;
    const offer = swapOffer(item, m, deload);
    ops.push(...(offer?.ops ?? []));
    changes.push(...(offer?.changes ?? []));
  }
  if (deload) return { ops, changes };
  if (item.type === "group") {
    const done = rounds(block);
    if (done !== item.rounds) {
      ops.push({ op: "update", id: item.id, fields: { rounds: done } });
      changes.push({ type: done > item.rounds ? "add_set" : "remove_set", itemId: item.id });
    }
    return { ops, changes };
  }
  const m = block.members[0]!;
  // Of a swapped exercise, what the plan had: only sets the user took out are missing there.
  const now = new Set((m.before ?? m.sets).map((s) => s.prescriptionId));
  // Where sets go with their side, which of them were also taken out by hand cannot be told.
  const gone = setsWithoutSide(item, m);
  const stays = (s: SetPrescription) => (gone.size > 0 ? !gone.has(s.id) : now.has(s.id));
  const remaining = item.sets.filter(stays);
  if (gone.size === 0 && remaining.length < item.sets.length) {
    changes.push({ type: "remove_set", itemId: item.id });
  }
  for (const s of item.sets) if (!stays(s)) ops.push({ op: "delete", id: s.id });
  const added = m.sets.filter((s) => s.added);
  if (added.length > 0) changes.push({ type: "add_set", itemId: item.id });
  added.forEach((s, i) =>
    ops.push({
      op: "insert",
      parent_id: item.id,
      index: remaining.length + i,
      entity: addedSet(m, s),
    }),
  );
  return { ops, changes };
}

/** Moves that turn `current` into `wanted` (same ids), placing one position at a time. */
function moveOps(sectionId: string, current: string[], wanted: string[]): PlanOp[] {
  const order = [...current];
  const ops: PlanOp[] = [];
  wanted.forEach((id, index) => {
    if (order[index] === id) return;
    order.splice(order.indexOf(id), 1);
    order.splice(index, 0, id);
    ops.push({ op: "move", id, parent_id: sectionId, index });
  });
  return ops;
}

/**
 * The items in the order the user moved them to, without the moves of what was then left out:
 * those keep their place in the plan. The moves are made again, one by one, in two orders: `all`
 * as the user saw it, and `ids` where what is left out never moved. A move goes between the same
 * two others in both, so the others always end in the order the user gave them.
 */
function movedOrder(state: WorkoutState, leftOut: Set<string>): { ids: string[]; moved: Set<string> } {
  const sections = state.prepared.session_template.workout.sections ?? [];
  const ids = sections.flatMap((section) => (section.items ?? []).map((item) => item.id));
  // Exercises added today count for where a move went, and are no part of the plan's order.
  const added = addedBlocks(state).map((block) => block.id);
  const all = [...ids, ...added];
  const moved = new Set<string>();
  const stays = (id: string) => !leftOut.has(id) && !added.includes(id);
  for (const change of state.plannedChanges) {
    if (change.type !== "move") continue;
    const { itemId, toIndex } = change;
    const from = all.indexOf(itemId);
    if (from === -1) continue; // not one of the plan's items
    all.splice(from, 1);
    all.splice(toIndex, 0, itemId);
    if (!stays(itemId)) continue;
    const before = all.slice(0, toIndex).findLast(stays);
    const after = all.slice(toIndex + 1).find(stays);
    ids.splice(ids.indexOf(itemId), 1);
    const first = before === undefined ? 0 : ids.indexOf(before) + 1;
    const last = after === undefined ? ids.length : ids.indexOf(after);
    ids.splice(Math.min(Math.max(toIndex, first), last), 0, itemId);
    moved.add(itemId);
  }
  return { ids, moved };
}

/** The plan ops for this session's changes, and the changes they express (for the offer). */
export function planOps(state: WorkoutState): PlanOffer {
  const blocks = blocksById(state);
  const leftOut = new Set(state.blocks.filter((b) => b.members.every(isLeftOut)).map((b) => b.id));
  const order = movedOrder(state, leftOut);
  const moves: PlanOp[] = [];
  const edits: PlanOp[] = [];
  const changes: ExpressedChange[] = [];
  for (const section of state.prepared.session_template.workout.sections ?? []) {
    const items = section.items ?? [];
    const planned = items.map((item) => item.id);
    const wanted = order.ids.filter((id) => planned.includes(id));
    // Today's workout went in the plan's order, but for what was left out: no move to offer.
    const did = (ids: string[]) => ids.filter((id) => !leftOut.has(id)).join();
    const sectionMoves = did(wanted) === did(planned) ? [] : moveOps(section.id, planned, wanted);
    moves.push(...sectionMoves);
    // The ops may shift neighbours too; the dialog names only what the user moved.
    if (sectionMoves.length > 0) {
      for (const id of wanted) if (order.moved.has(id)) changes.push({ type: "move", itemId: id });
    }
    for (const item of items) {
      const block = blocks.get(item.id);
      if (!block || leftOut.has(item.id)) continue;
      const offer = itemOps(item, block, state.prepared.deload_week);
      edits.push(...offer.ops);
      changes.push(...offer.changes);
    }
  }
  const last = state.prepared.session_template.workout.sections?.at(-1);
  const logged = new Set(liveSets(state).map((s) => s.itemId));
  addedBlocks(state)
    .filter((b) => last && logged.has(b.id) && !leftOut.has(b.id))
    .forEach((block, i) => {
      const [m] = block.members;
      const entity = { ...addedItem(block), sets: working(m!).map((s) => addedSet(m!, s)) };
      const index = (last!.items ?? []).length + i;
      edits.push({ op: "insert", parent_id: last!.id, index, entity });
      changes.push({ type: "add_exercise", itemId: block.id, slug: m!.slug });
    });
  return { ops: [...moves, ...edits], changes };
}
