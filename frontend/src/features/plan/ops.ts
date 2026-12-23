// Plan ops from UI intents, and the plan document types every plan screen shares.
//
// A plan changes only through ops (backend plans/ops.py): insert, update, delete and move,
// addressing entities by id, never by position. The editor turns each user action into a short
// list of ops with the builders below and sends them as one PATCH. The post-workout offer
// (features/workout/planOps.ts) uses the same types.
//
// `applyOps` is a small copy of the server's rules, so the editor can show a change at once
// (optimistic update) and still agree with the server: it works on a copy, addresses by id, and
// throws (with the server's error code) instead of applying half a list.
import type { components } from "../../api/schema";

type Schemas = components["schemas"];

export type PlanDocument = Schemas["PlanDocument-Output"];
export type Workout = Schemas["Workout-Output"];
export type Section = Schemas["Section-Output"];
export type ExerciseItem = Schemas["ExerciseItem-Output"];
export type GroupItem = Schemas["GroupItem-Output"];
export type GroupMember = Schemas["GroupMember-Output"];
export type PlanItem = ExerciseItem | GroupItem;
export type SetPrescription = Schemas["SetPrescription-Output"];
export type Target = SetPrescription["target"];
export type WarmupConfig = Schemas["WarmupConfig"];
export type Substitution = Schemas["PlanSubstitution"];

export type InsertOp = Schemas["InsertOp"];
export type UpdateOp = Schemas["UpdateOp"];
export type DeleteOp = Schemas["DeleteOp"];
export type MoveOp = Schemas["MoveOp"];
export type PlanOp = Schemas["PlanChange"]["ops"][number];

/** The plan itself, in ops (backend document.PLAN_ID). */
export const PLAN_ID = "plan";

/** Limits the server enforces (backend plans/document.py), checked before sending. */
export const MAX_GROUP_ROUNDS = 20;
export const MIN_GROUP_MEMBERS = 2;
export const MAX_GROUP_MEMBERS = 8;
export const MAX_REST_S = 900;
export const MAX_REPS = 200;
export const MAX_NAME_LENGTH = 80;
export const MAX_CUES_LENGTH = 2000;
export const MAX_NOTES_LENGTH = 20_000;
/** An item's own notes (shorter than a plan's or a workout's). */
export const MAX_ITEM_NOTES_LENGTH = 2000;
export const MAX_SECONDS_PER_REP = 60;
export const DELOAD_WEEKS = { min: 2, max: 16 } as const;

/** Defaults for what the editor adds (the mockup's library "Add": 3 × 8–12, 1:30 rest). */
const NEW_SETS = 3;
const NEW_TARGET: Target = { kind: "reps", min: 8, max: 12 };
const NEW_REST_S = 90;
/** Spec §9.4: the default warm-up, and the optional "heavier warm-up" step. */
export const DEFAULT_WARMUP_STEP = { percent: 40, reps: 10 } as const;
export const HEAVY_WARMUP_STEP = { percent: 80, reps: 6 } as const;

/** Ids are client-made uuids (36 characters; the server allows up to 64). */
export const newId = (): string => crypto.randomUUID();

// ---- Finding things --------------------------------------------------------------------

export interface ItemPlace {
  workout: Workout;
  section: Section;
  item: PlanItem;
  index: number;
}

export const sectionsOf = (workout: Workout): Section[] => workout.sections ?? [];
export const itemsOf = (section: Section): PlanItem[] => section.items ?? [];

/** Every item of the plan with where it sits, in document order. */
export function allItems(doc: PlanDocument): ItemPlace[] {
  return (doc.workouts ?? []).flatMap((workout) =>
    sectionsOf(workout).flatMap((section) =>
      itemsOf(section).map((item, index) => ({ workout, section, item, index })),
    ),
  );
}

export function findItem(doc: PlanDocument, itemId: string): ItemPlace | undefined {
  return allItems(doc).find((place) => place.item.id === itemId);
}

function exerciseItem(doc: PlanDocument, itemId: string): ExerciseItem {
  const item = findItem(doc, itemId)?.item;
  if (!item || item.type !== "exercise") throw new Error("unknown_id");
  return item;
}

// ---- Builders: one per UI intent ---------------------------------------------------------

/** A new workout at the end, on the first free weekday (weekday plans), with one unnamed section. */
export function addWorkout(doc: PlanDocument, name: string, id: string = newId()): InsertOp {
  const workouts = doc.workouts ?? [];
  const taken = new Set(workouts.map((w) => w.weekday));
  const weekday =
    doc.schedule === "weekdays" ? ([0, 1, 2, 3, 4, 5, 6].find((d) => !taken.has(d)) ?? null) : null;
  return {
    op: "insert",
    parent_id: PLAN_ID,
    index: workouts.length,
    entity: { id, name, weekday, notes: "", sections: [{ id: `${id}-s`, name: null }] },
  };
}

export function renameWorkout(workoutId: string, name: string): UpdateOp {
  return update(workoutId, { name });
}

/** A section at the end of a workout; `name` null is an unnamed block with no header. */
export function addSection(workout: Workout, name: string | null): InsertOp {
  return {
    op: "insert",
    parent_id: workout.id,
    index: sectionsOf(workout).length,
    entity: { id: newId(), name, items: [] },
  };
}

function newSet(): SetPrescription {
  return { id: newId(), target: NEW_TARGET, weight_kg: null, rest_s: NEW_REST_S, side: null };
}

export function addExercise(
  sectionId: string,
  slug: string,
  index: number,
  id: string = newId(),
): InsertOp {
  return {
    op: "insert",
    parent_id: sectionId,
    index,
    entity: {
      type: "exercise",
      id,
      exercise: slug,
      sets: Array.from({ length: NEW_SETS }, newSet),
    },
  };
}

/**
 * An exercise at the end of a workout (its last section). A workout with no sections gets an
 * unnamed one first. `itemId` is chosen by the caller, so the screen can select the new item at
 * once and a retry after a 409 keeps the same id. No ops if the workout is gone.
 */
export function addExerciseToWorkout(
  doc: PlanDocument,
  workoutId: string,
  slug: string,
  itemId: string,
): PlanOp[] {
  return atWorkoutEnd(doc, workoutId, itemId, (sectionId, index) =>
    addExercise(sectionId, slug, index, itemId),
  );
}

/**
 * `insert` at the end of a workout's last section; a workout with no sections gets an unnamed
 * one first (its id made from `itemId`, so a retry makes the same one). No ops if it is gone.
 */
function atWorkoutEnd(
  doc: PlanDocument,
  workoutId: string,
  itemId: string,
  insert: (sectionId: string, index: number) => InsertOp,
): PlanOp[] {
  const workout = (doc.workouts ?? []).find((w) => w.id === workoutId);
  if (!workout) return [];
  const section = sectionsOf(workout).at(-1);
  if (section) return [insert(section.id, itemsOf(section).length)];
  const sectionId = `${itemId}-s`;
  return [
    { op: "insert", parent_id: workoutId, index: 0, entity: { id: sectionId, name: null, items: [] } },
    insert(sectionId, 0),
  ];
}

/** Where a copy goes: the end of a workout, or a place in one of its sections (a drop). */
export interface CopyTarget {
  workoutId: string;
  sectionId?: string;
  index?: number;
}

/**
 * A copy of an item (an exercise, or a superset or circuit) with everything set on it: sets,
 * reps, weights, rest, sides, warm-up, increase rule and cues. Every id is new; `copyId` is the
 * item's, chosen by the caller like `addExerciseToWorkout`'s. Substitutions belong to the plan,
 * by exercise, so the copy has them already. No ops if the item or the workout is gone; a place
 * in a section that has gone falls back to the workout's end, as for a dropped exercise.
 */
export function copyItem(
  doc: PlanDocument,
  itemId: string,
  to: CopyTarget,
  copyId: string,
): PlanOp[] {
  const original = findItem(doc, itemId)?.item;
  if (!original) return [];
  const copy = structuredClone(original);
  copy.id = copyId;
  if (copy.type === "exercise") for (const set of copy.sets) set.id = newId();
  else for (const member of copy.members) member.id = newId();
  const insert = (sectionId: string, index: number): InsertOp => ({
    op: "insert",
    parent_id: sectionId,
    index,
    entity: copy,
  });
  const workout = (doc.workouts ?? []).find((w) => w.id === to.workoutId);
  const section = workout && sectionsOf(workout).find((s) => s.id === to.sectionId);
  if (section) return [insert(section.id, Math.min(to.index ?? Infinity, itemsOf(section).length))];
  return atWorkoutEnd(doc, to.workoutId, copyId, insert);
}

/** A superset or circuit of the given exercises, each doing `target` once per round. */
export function addGroup(
  sectionId: string,
  index: number,
  members: Pick<GroupMember, "exercise" | "target" | "weight_kg" | "side">[],
  { kind = "superset", rounds = NEW_SETS, restS = NEW_REST_S } = {},
): InsertOp {
  return {
    op: "insert",
    parent_id: sectionId,
    index,
    entity: {
      type: "group",
      id: newId(),
      kind,
      rounds: Math.min(MAX_GROUP_ROUNDS, Math.max(1, rounds)),
      rest_after_round_s: restS,
      members: members.map((m) => ({ id: newId(), cues: "", ...m })),
    },
  };
}

/** Another exercise at the end of a group, with the first member's target. */
export function addMember(group: GroupItem, slug: string): InsertOp {
  return {
    op: "insert",
    parent_id: group.id,
    index: group.members.length,
    entity: { id: newId(), exercise: slug, target: group.members[0]?.target ?? NEW_TARGET, cues: "" },
  };
}

/**
 * Turn an exercise and the one after it into a superset: each becomes a member with its first
 * set's target and weight, for as many rounds as the first had sets.
 */
export function pairAsSuperset(doc: PlanDocument, itemId: string): PlanOp[] {
  const place = findItem(doc, itemId);
  const next = place && itemsOf(place.section)[place.index + 1];
  if (!place || place.item.type !== "exercise" || next?.type !== "exercise") return [];
  const asMember = (item: ExerciseItem) => {
    const first = item.sets[0];
    return {
      exercise: item.exercise,
      target: first?.target ?? NEW_TARGET,
      weight_kg: first?.weight_kg ?? null,
      side: first?.side ?? null,
    };
  };
  const first = place.item.sets[0];
  return [
    addGroup(place.section.id, place.index, [asMember(place.item), asMember(next)], {
      rounds: place.item.sets.length || NEW_SETS,
      restS: first?.rest_s ?? NEW_REST_S,
    }),
    removeEntity(place.item.id),
    removeEntity(next.id),
  ];
}

/** Any leaf fields of one entity (the plan itself is `PLAN_ID`). */
export function update(id: string, fields: Record<string, unknown>): UpdateOp {
  return { op: "update", id, fields };
}

export function updateSet(setId: string, fields: Partial<Omit<SetPrescription, "id">>): UpdateOp {
  return update(setId, fields);
}

/** Another set like the last one (or a default set when there is none), with a new id. */
export function addSet(doc: PlanDocument, itemId: string): InsertOp {
  const item = exerciseItem(doc, itemId);
  const last = item.sets.at(-1);
  return {
    op: "insert",
    parent_id: itemId,
    index: item.sets.length,
    entity: last ? { ...last, id: newId() } : newSet(),
  };
}

export function removeEntity(id: string): DeleteOp {
  return { op: "delete", id };
}

/**
 * Move an item one place up (-1) or down (1) in its section; at the section's edge it goes to
 * the end / start of the neighbouring section. No ops at the workout's first or last place.
 */
export function moveItem(doc: PlanDocument, itemId: string, direction: -1 | 1): PlanOp[] {
  const place = findItem(doc, itemId);
  if (!place) return [];
  const sections = sectionsOf(place.workout);
  const target = place.index + direction;
  if (target >= 0 && target < itemsOf(place.section).length)
    return [move(itemId, place.section.id, target)];
  const neighbour = sections[sections.indexOf(place.section) + direction];
  if (!neighbour) return [];
  return [move(itemId, neighbour.id, direction < 0 ? itemsOf(neighbour).length : 0)];
}

/** Move to `index` in `parentId`'s list, counted after taking the entity out (as the server). */
export function move(id: string, parentId: string, index: number): MoveOp {
  return { op: "move", id, parent_id: parentId, index };
}

/**
 * The warm-up switch. `extraHeavy` false: warm-up sets on or off (on starts at 40% × 10).
 * `extraHeavy` true: "Add a heavier warm-up" adds the 80% × 6 step (turning warm-ups on), or
 * takes it away again.
 */
export function toggleWarmup(doc: PlanDocument, itemId: string, extraHeavy: boolean): UpdateOp {
  const current = exerciseItem(doc, itemId).warmup;
  const steps = current?.sets?.length ? current.sets : [DEFAULT_WARMUP_STEP];
  if (!extraHeavy) {
    return update(itemId, { warmup: { enabled: !current?.enabled, sets: steps } });
  }
  const heavy = steps.some(isHeavyStep);
  return update(itemId, {
    warmup: {
      enabled: true,
      sets: heavy ? steps.filter((s) => !isHeavyStep(s)) : [...steps, HEAVY_WARMUP_STEP],
    },
  });
}

/** The top of the rep ranges of an item's sets (null when none is measured in reps). */
export function mostReps(sets: SetPrescription[]): number | null {
  const reps = sets.flatMap((s) => (s.target.kind === "reps" ? [s.target.max] : []));
  return reps.length ? Math.max(...reps) : null;
}

// ---- Plan-level lists, always rebuilt from the plan as it is now --------------------------

export function addSubstitution(doc: PlanDocument, row: Substitution): PlanOp[] {
  return [update(PLAN_ID, { substitutions: [...(doc.substitutions ?? []), row] })];
}

/** Remove the row with this avoid + use (not a position, which may have shifted). */
export function removeSubstitution(
  doc: PlanDocument,
  row: Pick<Substitution, "avoid" | "use">,
): PlanOp[] {
  const rows = doc.substitutions ?? [];
  const at = rows.findIndex((r) => r.avoid === row.avoid && r.use === row.use);
  if (at < 0) return [];
  return [update(PLAN_ID, { substitutions: rows.filter((_, i) => i !== at) })];
}

/** A set prescription or group member by id (the two things that carry a target). */
export function findTargetHolder(
  doc: PlanDocument,
  id: string,
): SetPrescription | GroupMember | undefined {
  for (const { item } of allItems(doc)) {
    const found =
      item.type === "exercise"
        ? item.sets.find((s) => s.id === id)
        : item.members.find((m) => m.id === id);
    if (found) return found;
  }
  return undefined;
}

/** One edit to a target: the fields changed, for a target of `kind` (all of them for a new kind). */
export interface TargetEdit {
  kind: Target["kind"];
  fields: Record<string, unknown>;
}

/**
 * Set a set's or group member's target. The edited fields are merged into the target as it is
 * in `doc` now, so a retry after a 409 keeps what another device changed in the other fields.
 * A different kind replaces the target whole. No ops if the holder is gone.
 */
export function editTarget(doc: PlanDocument, holderId: string, edit: TargetEdit): PlanOp[] {
  const holder = findTargetHolder(doc, holderId);
  if (!holder) return [];
  const target =
    holder.target.kind === edit.kind
      ? { ...holder.target, ...edit.fields }
      : { kind: edit.kind, ...edit.fields };
  return [update(holderId, { target })];
}

/**
 * A library exercise dropped at `index` of a section: the index is clamped to the section as it
 * is now; if the section has gone, the exercise goes to the end of its workout instead.
 */
export function dropExercise(
  doc: PlanDocument,
  workoutId: string,
  sectionId: string,
  index: number,
  slug: string,
  itemId: string,
): PlanOp[] {
  for (const workout of doc.workouts ?? []) {
    const section = sectionsOf(workout).find((s) => s.id === sectionId);
    if (section)
      return [addExercise(sectionId, slug, Math.min(index, itemsOf(section).length), itemId)];
  }
  return addExerciseToWorkout(doc, workoutId, slug, itemId);
}

export const isHeavyStep = (step: { percent: number; reps: number }) =>
  step.percent === HEAVY_WARMUP_STEP.percent && step.reps === HEAVY_WARMUP_STEP.reps;

// ---- Applying ops locally (the optimistic copy) -----------------------------------------

type Json = Record<string, unknown>;

type Kind = "plan" | "workout" | "section" | "item" | "set";

/** Each kind's child list and the kind of its children, as in the server's CHILDREN table. */
function childList(entity: Json, kind: Kind): [Json[], Kind] | null {
  switch (kind) {
    case "plan":
      return [(entity.workouts ??= []) as Json[], "workout"];
    case "workout":
      return [(entity.sections ??= []) as Json[], "section"];
    case "section":
      return [(entity.items ??= []) as Json[], "item"];
    case "item":
      return [(entity.type === "group" ? entity.members : entity.sets) as Json[], "set"];
    case "set":
      return null;
  }
}

interface Node {
  entity: Json;
  kind: Kind;
  siblings: Json[] | null; // null for the plan
}

function index(tree: Json): Map<string, Node> {
  const nodes = new Map<string, Node>([[PLAN_ID, { entity: tree, kind: "plan", siblings: null }]]);
  const visit = (entity: Json, kind: Kind) => {
    const children = childList(entity, kind);
    if (!children) return;
    const [list, childKind] = children;
    for (const child of list) {
      nodes.set(String(child.id), { entity: child, kind: childKind, siblings: list });
      visit(child, childKind);
    }
  };
  visit(tree, "plan");
  return nodes;
}

function existing(nodes: Map<string, Node>, id: string): Node {
  const node = nodes.get(id);
  if (!node) throw new Error("unknown_id");
  return node;
}

function targetList(nodes: Map<string, Node>, parentId: string): Json[] {
  const parent = existing(nodes, parentId);
  const children = childList(parent.entity, parent.kind);
  if (!children) throw new Error("wrong_parent_type");
  return children[0];
}

/** `ops` applied in order to a copy of `doc`. Throws the server's error code on a bad op. */
export function applyOps(doc: PlanDocument, ops: PlanOp[]): PlanDocument {
  const tree = structuredClone(doc) as unknown as Json;
  for (const op of ops) {
    const nodes = index(tree);
    switch (op.op) {
      case "insert": {
        const list = targetList(nodes, op.parent_id);
        if (op.index > list.length) throw new Error("index_out_of_range");
        list.splice(op.index, 0, structuredClone(op.entity));
        break;
      }
      case "update":
        Object.assign(existing(nodes, op.id).entity, structuredClone(op.fields));
        break;
      case "delete": {
        const node = existing(nodes, op.id);
        if (!node.siblings) throw new Error("unknown_id");
        node.siblings.splice(node.siblings.indexOf(node.entity), 1);
        break;
      }
      case "move": {
        const node = existing(nodes, op.id);
        if (!node.siblings) throw new Error("unknown_id");
        const list = targetList(nodes, op.parent_id);
        node.siblings.splice(node.siblings.indexOf(node.entity), 1);
        if (op.index > list.length) throw new Error("index_out_of_range");
        list.splice(op.index, 0, node.entity);
        break;
      }
    }
  }
  return tree as unknown as PlanDocument;
}
