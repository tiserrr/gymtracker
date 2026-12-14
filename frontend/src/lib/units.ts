// Weights are stored in kilograms (decimal strings with 3 places, as the API sends them) and
// shown in the user's unit. Review Focus 3: a lb user who enters 135 must see 135 again.
//
// Why the round trip holds: kg keeps 3 decimals, so converting lb -> kg loses at most
// 0.0005 kg = 0.0011 lb, far below the 0.05 lb that rounding to 0.1 lb would need to drift.

export type Units = "kg" | "lb";

/** Exact by definition (international pound, 1959). */
export const KG_PER_LB = 0.45359237;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** A weight from the API (kg as a decimal string) in the user's unit, ready to show. */
export function toDisplay(kg: string, units: Units): number {
  const value = Number(kg);
  // Number() drops trailing zeros: "60.000" becomes 60.
  return units === "lb" ? roundTo(value / KG_PER_LB, 1) : roundTo(value, 3);
}

/** A weight the user entered, as the kg decimal string the API stores (3 places). */
export function fromDisplay(value: number, units: Units): string {
  const kg = units === "lb" ? value * KG_PER_LB : value;
  return roundTo(kg, 3).toFixed(3);
}

/**
 * The +/- step in the user's unit. In kg it is the user's increment for the equipment.
 * Pound equipment comes in its own sizes, so the kg increment class is mapped instead of
 * converted: plate-sized steps (2.5 kg and up, i.e. a pair of the smallest barbell plates)
 * become 5 lb, and smaller steps (dumbbells, fine increments) become 2.5 lb.
 */
export function stepFor(units: Units, stepKg: number): number {
  if (units === "kg") return stepKg;
  return stepKg >= 2.5 ? 5 : 2.5;
}

/** The API may type a decimal as `number | string`; the app always handles kg as a string. */
export function kgString(value: number | string): string {
  return typeof value === "string" ? value : value.toFixed(3);
}
