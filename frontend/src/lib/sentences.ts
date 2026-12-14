// Words over numbers (spec §10): a plain sentence comparing today's set with last time.
// Returns an i18n key and its values, so the caller translates and the logic stays testable.

import { toDisplay, type Units } from "./units";

export interface SetFigures {
  kg?: number;
  reps?: number;
}

export interface Sentence {
  key: string;
  values: Record<string, string>;
  /** Set for sentences with plural forms; i18next picks the form from it. */
  count?: number;
}

function formatAmount(amount: number, units: Units, locale: string): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(amount);
  return `${number} ${units}`;
}

export function describeChange(
  today: SetFigures,
  last: SetFigures | undefined,
  units: Units,
  locale = "en",
): Sentence {
  if (last === undefined || (last.kg === undefined && last.reps === undefined)) {
    return { key: "change.first_time", values: {} };
  }

  if (today.kg !== undefined && last.kg !== undefined) {
    // Compare in the unit the user sees, so 130 -> 135 lb reads "5 lb", not "5.000001 lb".
    const now = toDisplay(String(today.kg), units);
    const before = toDisplay(String(last.kg), units);
    const difference = Math.round((now - before) * 1000) / 1000;
    if (difference !== 0) {
      return {
        key: difference > 0 ? "change.more_kg" : "change.less_kg",
        values: { amount: formatAmount(Math.abs(difference), units, locale) },
      };
    }
  }

  if (today.reps !== undefined && last.reps !== undefined && today.reps !== last.reps) {
    const n = Math.abs(today.reps - last.reps);
    return {
      key: today.reps > last.reps ? "change.more_reps" : "change.fewer_reps",
      values: { n: String(n) },
      count: n,
    };
  }

  return { key: "change.same", values: {} };
}
