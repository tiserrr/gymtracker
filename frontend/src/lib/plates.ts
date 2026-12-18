// Achievement plates (ADR 0005): round weights reached on a lift, workouts done, weight lifted.
//
// The same rules as `backend/src/gymtracker/progress/plates.py`; both run
// `fixtures/plate-cases.json`. Nothing is stored. A weight is worked out in the user's unit,
// rounded as the app shows it (`toDisplay`: kg to 3 decimals, lb to 1), then handled as a whole
// number of thousandths of a kilo or tenths of a pound, so no comparison or cut is a float one.

import type { Marks } from "./bests";
import { KG_PER_LB, toDisplay, type Units } from "./units";

export type Family = "weight" | "workouts" | "lifted";

/** The next plate of a family: where it is, where the road to it began, and how far along. */
export interface Goal {
  family: Family;
  next: number;
  base: number;
  now: number;
  fraction: number; // (now - base) / (next - base), cut to 4 decimals
  toGo: number;
}

/** Equipment (dataset names, lower case) that has no weight plates, even with a weight logged. */
const NO_PLATES = new Set(["body only", "bands", "foam roll", "medicine ball", "exercise ball"]);
const DUMBBELLS = new Set(["dumbbell", "kettlebell", "kettlebells"]);

// Workouts done: these, then every 50. Weight lifted, in tonnes: these, then every 100.
const FIRST_MILESTONES = { workouts: [1, 5, 10, 25, 50, 100], lifted: [10, 25, 50, 100] };
const THEN_EVERY = { workouts: 50, lifted: 100 };

/** Whole numbers per unit of the user's weight: thousandths of a kilo, tenths of a pound. */
const SCALE: Record<Units, number> = { kg: 1000, lb: 10 };

type NextPlate = (scaled: number) => number;

function every(step: number): NextPlate {
  return (value) => Math.floor(value / step) * step + step;
}

/** The function giving the next plate above a weight, or null for equipment without plates. */
function ladder(equipment: string, units: Units): NextPlate | null {
  const name = equipment.trim().toLowerCase();
  if (NO_PLATES.has(name)) return null;
  if (DUMBBELLS.has(name)) {
    if (units === "kg") {
      // every 2 kg up to 10, then every 5
      return (value) => (value < 10_000 ? every(2000)(value) : every(5000)(value));
    }
    // every 5 lb up to 25, then every 10 (35, 45, ...)
    return (value) => (value < 250 ? every(50)(value) : 250 + every(100)(value - 250));
  }
  return units === "kg" ? every(10_000) : every(200);
}

function scaled(kg: string, units: Units): number {
  return Math.round(toDisplay(kg, units) * SCALE[units]);
}

function fraction(now: number, base: number, goal: number): number {
  return Math.floor(((now - base) * 10_000) / (goal - base)) / 10_000;
}

function goalOf(family: Family, next: number, base: number, now: number, scale: number): Goal {
  return {
    family,
    next: next / scale,
    base: base / scale,
    now: now / scale,
    fraction: fraction(now, base, next),
    toGo: (next - now) / scale,
  };
}

/** The lift's start and best in the user's scaled unit, or null while it has no start. */
function startAndBest(m: Marks, units: Units): [number, number] | null {
  if (m.start_kg === null || m.left_kg === null || m.right_kg === null) return null;
  const best = Math.min(scaled(m.left_kg, units), scaled(m.right_kg, units));
  return [scaled(m.start_kg, units), best];
}

function platesWon(start: number, best: number, nextPlate: NextPlate): number[] {
  const plates: number[] = [];
  for (let plate = nextPlate(start); plate <= best; plate = nextPlate(plate)) plates.push(plate);
  return plates;
}

/** The weight plates a lift has won, lowest first, in the user's unit. */
export function weightPlatesWon(m: Marks, equipment: string, units: Units): number[] {
  const nextPlate = ladder(equipment, units);
  const range = startAndBest(m, units);
  if (nextPlate === null || range === null) return [];
  return platesWon(range[0], range[1], nextPlate).map((plate) => plate / SCALE[units]);
}

/** The next weight plate of a lift, or null without plates for it or without a start. */
export function weightGoal(m: Marks, equipment: string, units: Units): Goal | null {
  const nextPlate = ladder(equipment, units);
  const range = startAndBest(m, units);
  if (nextPlate === null || range === null) return null;
  const [start, best] = range;
  const base = Math.max(start, ...platesWon(start, best, nextPlate));
  return goalOf("weight", nextPlate(best), base, best, SCALE[units]);
}

/** The weight plates won by the session that took the lift from `before` to `after`. */
export function weightPlatesBetween(before: Marks, after: Marks, equipment: string, units: Units): number[] {
  const had = new Set(weightPlatesWon(before, equipment, units));
  return weightPlatesWon(after, equipment, units).filter((plate) => !had.has(plate));
}

/** Milestones of `workouts` or `lifted` in thousandths: those up to `limit`, then the first above. */
function milestones(family: "workouts" | "lifted", limit: number): number[] {
  const all = [...FIRST_MILESTONES[family]];
  let last = all[all.length - 1]!;
  while (last * 1000 <= limit) {
    last += THEN_EVERY[family];
    all.push(last);
  }
  return all.map((milestone) => milestone * 1000);
}

function milli(value: number): number {
  return Math.round(value * 1000);
}

/** The next milestone above `value`; the road starts at the last one won, or at 0. */
export function milestoneGoal(family: "workouts" | "lifted", value: number): Goal {
  const now = milli(value);
  const all = milestones(family, now);
  const base = Math.max(0, ...all.filter((milestone) => milestone <= now));
  return goalOf(family, all.find((milestone) => milestone > now)!, base, now, 1000);
}

/** The milestones reached when `value` went from `before` to `after`. */
export function milestonesBetween(family: "workouts" | "lifted", before: number, after: number): number[] {
  return milestones(family, milli(after))
    .filter((milestone) => milestone > milli(before) && milestone <= milli(after))
    .map((milestone) => milestone / 1000);
}

/** a / b rounded half up, for whole numbers. */
function divideHalfUp(a: bigint, b: bigint): bigint {
  return (2n * a + b) / (2n * b);
}

/**
 * Total weight lifted as the plates count it: tonnes, or tons of 2000 lb (3 decimals, half up).
 * `volumeKg` is a kg decimal string; the sum is done on whole numbers so a tie rounds up.
 */
export function lifted(volumeKg: string, units: Units): number {
  const [whole, fractionDigits = ""] = volumeKg.split(".");
  const digits = BigInt(whole + fractionDigits); // volume in 10^-places kg
  const places = 10n ** BigInt(fractionDigits.length);
  if (units === "kg") return Number(divideHalfUp(digits, places)) / 1000; // 1000 kg is a tonne
  // kg / KG_PER_LB / 2000 tons, in thousandths; KG_PER_LB = 45359237 / 10^8
  const perLb = BigInt(Math.round(KG_PER_LB * 1e8));
  return Number(divideHalfUp(digits * 10n ** 8n * 1000n, places * perLb * 2000n)) / 1000;
}
