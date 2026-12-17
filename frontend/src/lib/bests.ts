// A lift's marks and personal bests, worked out as each session ends (ADR 0005, spec §5.4).
//
// The same rules as `backend/src/gymtracker/progress/bests.py`; both run
// `fixtures/plate-cases.json`. Weights travel as kg decimal strings (as the API sends them) and
// are compared in thousandths of a kilo, as whole numbers, never as floats.
//
// A set counts for the weight when it has a weight above 0 and at least 1 rep. A set done on one
// side counts for that side; a set without a side counts for both.

export interface Marks {
  start_kg: string | null; // the best after the first session in which the lift has one
  left_kg: string | null; // the heaviest weight of each side
  right_kg: string | null;
  reps: number | null; // most reps in a set, longest time, longest distance
  seconds: number | null;
  meters: number | null;
  sessions: number;
}

export interface SetFact {
  id: string;
  side: "left" | "right" | null;
  kg: string | null;
  reps: number | null;
  seconds: number | null;
  meters: number | null;
}

/** Thousandths of a kilo from a kg decimal string; exact only up to 3 decimals, as the API sends. */
function thousandths(kg: string): number {
  return Math.round(Number(kg) * 1000);
}

function kgFromThousandths(milli: number): string {
  return (milli / 1000).toFixed(3);
}

/** The heaviest weight of each side so far, in thousandths of a kilo. */
interface Sides {
  left: number | null;
  right: number | null;
}

function sidesOf(marks: Marks | null): Sides {
  return {
    left: marks?.left_kg == null ? null : thousandths(marks.left_kg),
    right: marks?.right_kg == null ? null : thousandths(marks.right_kg),
  };
}

function higher(current: number | null, value: number): number {
  return current === null || value > current ? value : current;
}

function positive(value: number | null): number | null {
  return value !== null && value >= 1 ? value : null;
}

function countsForWeight(fact: SetFact): boolean {
  return fact.kg !== null && thousandths(fact.kg) > 0 && fact.reps !== null && fact.reps >= 1;
}

function addToSides(sides: Sides, fact: SetFact): Sides {
  if (!countsForWeight(fact)) return sides;
  const milli = thousandths(fact.kg as string);
  return {
    left: fact.side === "right" ? sides.left : higher(sides.left, milli),
    right: fact.side === "left" ? sides.right : higher(sides.right, milli),
  };
}

/** The lower side; null unless both sides have a weight. */
function bestOf(sides: Sides): number | null {
  return sides.left === null || sides.right === null ? null : Math.min(sides.left, sides.right);
}

/** The marks after one more finished session. `null` marks: the lift's first session. */
export function addSession(marks: Marks | null, sets: SetFact[]): Marks {
  const sides = sets.reduce(addToSides, sidesOf(marks));
  let { reps, seconds, meters } = marks ?? { reps: null, seconds: null, meters: null };
  for (const fact of sets) {
    const [r, s, m] = [positive(fact.reps), positive(fact.seconds), positive(fact.meters)];
    if (r !== null) reps = higher(reps, r);
    if (s !== null) seconds = higher(seconds, s);
    if (m !== null) meters = higher(meters, m);
  }
  const best = bestOf(sides);
  return {
    start_kg: marks?.start_kg ?? (best === null ? null : kgFromThousandths(best)),
    left_kg: sides.left === null ? null : kgFromThousandths(sides.left),
    right_kg: sides.right === null ? null : kgFromThousandths(sides.right),
    reps,
    seconds,
    meters,
    sessions: (marks?.sessions ?? 0) + 1,
  };
}

/** The bests with today's sets in, while the session is still open: start and sessions stay. */
export function withLive(marks: Marks | null, sets: SetFact[]): Marks {
  return {
    ...addSession(marks, sets),
    start_kg: marks?.start_kg ?? null,
    sessions: marks?.sessions ?? 0,
  };
}

/** The first set of the session that reached the session's best, if that beats the lift's. */
function weightRecord(before: Sides, sets: SetFact[]): string | null {
  const oldBest = bestOf(before);
  const bests: (number | null)[] = [];
  let running = before;
  for (const fact of sets) {
    running = addToSides(running, fact);
    bests.push(bestOf(running)); // the best after each set
  }
  const finalBest = bestOf(running);
  if (oldBest === null || finalBest === null || finalBest <= oldBest) return null;
  return sets[bests.indexOf(finalBest)]!.id;
}

/** The first set with the session's highest value, if it beats `before` (null: no best yet). */
function countRecord(values: [string, number | null][], before: number | null): string | null {
  const counted = values.filter((v): v is [string, number] => v[1] !== null);
  if (before === null || counted.length === 0) return null;
  const top = Math.max(...counted.map(([, value]) => value));
  return top <= before ? null : counted.find(([, value]) => value === top)![0];
}

/**
 * Ids of the record sets of this session, given the lift's marks before it. A record takes the
 * lift to a new heaviest weight (both sides, for a one-sided lift); at most one per session,
 * never in the lift's first weighted session. A lift without weight uses the most reps, the
 * longest time or the longest distance.
 */
export function recordIds(marks: Marks | null, sets: SetFact[]): Set<string> {
  const before = sidesOf(marks);
  const weighted = before.left !== null || before.right !== null || sets.some(countsForWeight);
  const id = weighted
    ? weightRecord(before, sets)
    : (countRecord(sets.map((f) => [f.id, positive(f.reps)]), marks?.reps ?? null) ??
      countRecord(sets.map((f) => [f.id, positive(f.seconds)]), marks?.seconds ?? null) ??
      countRecord(sets.map((f) => [f.id, positive(f.meters)]), marks?.meters ?? null));
  return new Set(id === null ? [] : [id]);
}
