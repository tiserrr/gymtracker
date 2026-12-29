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
//   swapped exercise   -> update the item's (or group member's) `exercise`
//   added/removed sets -> insert at the end / delete the plan's set; for a group, update `rounds`
//   moved exercise     -> moves inside its own section, to the order the user did them in
// What was skipped or left out is never offered, nor what was changed about it before: that was
// about today (adjust-today design §9). In a superset this goes for the exercise skipped only.
// Set counts are left out in a deload week: today's workout has fewer sets than the plan, so
// "the plan minus a set" cannot be told apart from the deload.
import {
  MAX_GROUP_ROUNDS,
  type PlanItem,
  type PlanOp,
  type SetPrescription,
  type Workout,
} from "../plan/ops";
import type { Block, Member, WorkoutState } from "./workoutMachine";

function blocksById(state: Pick<WorkoutState, "blocks">): Map<string, Block> {
  return new Map(state.blocks.map((b) => [b.id, b]));
}

/** The working sets of an exercise block, as plan set prescriptions. */
function prescriptions(block: Block, planned: SetPrescription[]): SetPrescription[] {
  const byId = new Map(planned.map((s) => [s.id, s]));
  return block.members[0]!.sets.flatMap((s): SetPrescription[] => {
    if (s.kind !== "working") return [];
    if (s.prescriptionId !== null)
      return byId.has(s.prescriptionId) ? [byId.get(s.prescriptionId)!] : [];
    return [
      { id: s.key, rest_s: s.restS, side: s.planSide, target: s.target, weight_kg: s.planWeightKg },
    ];
  });
}

/** A group's rounds as performed, within what a plan allows (1 to 20), so it always validates. */
function rounds(block: Block): number {
  return Math.min(MAX_GROUP_ROUNDS, Math.max(1, block.members[0]!.sets.length));
}

function performedItem(item: PlanItem, block: Block | undefined): PlanItem {
  if (!block) return item;
  if (item.type === "exercise") {
    return { ...item, exercise: block.members[0]!.slug, sets: prescriptions(block, item.sets) };
  }
  return {
    ...item,
    rounds: rounds(block),
    members: item.members.map((m) => ({
      ...m,
      exercise: block.members.find((b) => b.itemId === m.id)?.slug ?? m.exercise,
    })),
  };
}

export function performedSnapshot(state: Pick<WorkoutState, "blocks" | "prepared">): Workout {
  const blocks = blocksById(state);
  const workout = state.prepared.session_template.workout;
  return {
    ...workout,
    sections: (workout.sections ?? []).map((section) => ({
      ...section,
      items: (section.items ?? []).map((item) => performedItem(item, blocks.get(item.id))),
    })),
  };
}

/** One change the offer lists: exactly what the ops express, in words for the dialog. */
export type ExpressedChange =
  | { type: "add_set" | "remove_set" | "move"; itemId: string }
  | { type: "swap"; itemId: string; from: string; to: string };

export interface PlanOffer {
  ops: PlanOp[];
  changes: ExpressedChange[];
}

/** Skipped, or left out before the workout: about today, not about the plan. */
const isLeftOut = (m: Member) => m.skipped === "user";

function itemOps(item: PlanItem, block: Block, countSets: boolean): PlanOffer {
  const ops: PlanOp[] = [];
  const changes: ExpressedChange[] = [];
  for (const m of block.members) {
    if (m.slug === m.plannedSlug || isLeftOut(m)) continue;
    ops.push({ op: "update", id: m.itemId, fields: { exercise: m.slug } });
    changes.push({ type: "swap", itemId: m.itemId, from: m.plannedSlug, to: m.slug });
  }
  if (!countSets) return { ops, changes };
  if (item.type === "group") {
    const done = rounds(block);
    if (done !== item.rounds) {
      ops.push({ op: "update", id: item.id, fields: { rounds: done } });
      changes.push({ type: done > item.rounds ? "add_set" : "remove_set", itemId: item.id });
    }
    return { ops, changes };
  }
  const kept = new Set(block.members[0]!.sets.map((s) => s.prescriptionId));
  const remaining = item.sets.filter((s) => kept.has(s.id));
  if (remaining.length < item.sets.length) changes.push({ type: "remove_set", itemId: item.id });
  for (const s of item.sets) if (!kept.has(s.id)) ops.push({ op: "delete", id: s.id });
  const added = block.members[0]!.sets.filter((s) => s.added);
  if (added.length > 0) changes.push({ type: "add_set", itemId: item.id });
  added.forEach((s, i) =>
    ops.push({
      op: "insert",
      parent_id: item.id,
      index: remaining.length + i,
      entity: {
        id: s.key,
        rest_s: s.restS,
        side: s.planSide,
        target: s.target,
        weight_kg: s.planWeightKg,
      },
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
  const all = sections.flatMap((section) => (section.items ?? []).map((item) => item.id));
  const ids = [...all];
  const moved = new Set<string>();
  const stays = (id: string) => !leftOut.has(id);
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
  const countSets = !state.prepared.deload_week;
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
      const offer = itemOps(item, block, countSets);
      edits.push(...offer.ops);
      changes.push(...offer.changes);
    }
  }
  return { ops: [...moves, ...edits], changes };
}
