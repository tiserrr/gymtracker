// One figure for every set of an exercise, as the exercise sheet's steppers change it: the ops
// for all its sets go in one change. Each works on the plan as it is when it is sent, and gives
// no ops when the exercise has gone or nothing would change.
import {
  type ExerciseItem,
  findItem,
  newId,
  type PlanDocument,
  type PlanOp,
  removeEntity,
  type SetPrescription,
  updateSet,
} from "./ops";

/** What `shared` says when the sets do not agree. */
export const DIFFERENT = "different";

/** The figure all sets have, null when none has one, or DIFFERENT. */
export function shared<T>(values: (T | null)[]): T | null | typeof DIFFERENT {
  return new Set(values).size > 1 ? DIFFERENT : (values[0] ?? null);
}

function setsOf(doc: PlanDocument, itemId: string): ExerciseItem["sets"] {
  const item = findItem(doc, itemId)?.item;
  return item?.type === "exercise" ? item.sets : [];
}

/** Sets like the last one added at the end, or taken from the end; one always stays. */
export function setSetCount(doc: PlanDocument, itemId: string, count: number): PlanOp[] {
  const sets = setsOf(doc, itemId);
  const last = sets.at(-1);
  if (!last) return [];
  const wanted = Math.max(1, count);
  if (wanted < sets.length) return sets.slice(wanted).map((set) => removeEntity(set.id));
  return Array.from({ length: wanted - sets.length }, (_, i) => ({
    op: "insert",
    parent_id: itemId,
    index: sets.length + i,
    entity: { ...last, id: newId() },
  }));
}

type SetFields = Partial<Omit<SetPrescription, "id">>;

/** `edit` on each set; a set it returns null for stays as it is. */
function eachSet(
  doc: PlanDocument,
  itemId: string,
  edit: (set: SetPrescription) => SetFields | null,
): PlanOp[] {
  return setsOf(doc, itemId).flatMap((set) => {
    const fields = edit(set);
    return fields ? [updateSet(set.id, fields)] : [];
  });
}

/** Lowest above the highest raises the highest with it. */
export function setLowestReps(doc: PlanDocument, itemId: string, min: number): PlanOp[] {
  return eachSet(doc, itemId, ({ target }) =>
    target.kind === "reps" && target.min !== min
      ? { target: { ...target, min, max: Math.max(min, target.max) } }
      : null,
  );
}

/** Highest below the lowest lowers the lowest with it. */
export function setHighestReps(doc: PlanDocument, itemId: string, max: number): PlanOp[] {
  return eachSet(doc, itemId, ({ target }) =>
    target.kind === "reps" && target.max !== max
      ? { target: { ...target, max, min: Math.min(max, target.min) } }
      : null,
  );
}

/** The longest of a timed target; the shortest keeps its distance from it. */
export function setSeconds(doc: PlanDocument, itemId: string, longest: number): PlanOp[] {
  return eachSet(doc, itemId, ({ target }) =>
    target.kind === "time" && target.max_s !== longest
      ? {
          target: {
            ...target,
            max_s: longest,
            min_s: Math.max(1, longest - (target.max_s - target.min_s)),
          },
        }
      : null,
  );
}

export function setMetres(doc: PlanDocument, itemId: string, meters: number): PlanOp[] {
  return eachSet(doc, itemId, ({ target }) =>
    target.kind === "distance" && target.meters !== meters ? { target: { ...target, meters } } : null,
  );
}

export function setStartingWeight(doc: PlanDocument, itemId: string, kg: string | null): PlanOp[] {
  return eachSet(doc, itemId, (set) =>
    (set.weight_kg ?? null) === kg ? null : { weight_kg: kg },
  );
}

export function setRest(doc: PlanDocument, itemId: string, seconds: number): PlanOp[] {
  return eachSet(doc, itemId, (set) => (set.rest_s === seconds ? null : { rest_s: seconds }));
}
