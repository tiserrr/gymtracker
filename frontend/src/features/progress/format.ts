// Figures as words on the Progress screen. Sets are written as everywhere else
// (workout/format.ts); added here are a change between two sets and a day in a table.
import type { TFunction } from "i18next";

import type { components } from "../../api/schema";
import { calendarDay, formatShortDay } from "../../components/charts/dates";
import { toDisplay, type Units } from "../../lib/units";
import { formatSet, lastFigures } from "../workout/format";
import type { SetValues } from "../workout/workoutMachine";

type Figures = components["schemas"]["SetFigures"];

export function setValues(figures: Figures): SetValues {
  const { kg, reps, seconds, meters } = figures;
  return { kg, reps, duration_s: seconds, distance_m: meters };
}

/** "52.5 kg × 8", "12 reps". */
export function fullSet(t: TFunction, figures: Figures, units: Units, locale: string): string {
  return formatSet(t, setValues(figures), units, locale);
}

/** As a table's column has it, the unit left to the other figures: "52.5 × 8". */
export function shortSet(t: TFunction, values: SetValues, units: Units, locale: string): string {
  return lastFigures(t, values, units, locale);
}

/** A day in a list or a table: "14 Dec", with its year when that is not this one. */
export function shortDay(iso: string, locale: string): string {
  const day = calendarDay(iso);
  return formatShortDay(day, locale, day.getUTCFullYear() !== new Date().getFullYear());
}

/** A change with its sign; less is stated as plainly as more. */
function signed(t: TFunction, change: number, say: (amount: number) => string): string {
  return t(change > 0 ? "progress.plus" : "progress.minus", { amount: say(Math.abs(change)) });
}

/** What changed between two best sets: the weight, else the reps, the time or the distance. */
export function changeWords(
  t: TFunction,
  first: Figures,
  now: Figures,
  units: Units,
  locale: string,
): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const weight = (figures: Figures) => (figures.kg === null ? 0 : toDisplay(figures.kg, units));
  const kg = Math.round((weight(now) - weight(first)) * 1000) / 1000;
  if (kg !== 0) return signed(t, kg, (n) => `${number.format(n)} ${units}`);
  const counts = [
    ["reps", (n: number) => t("figures.reps", { count: n })],
    ["seconds", (n: number) => t("figures.seconds", { n })],
    ["meters", (n: number) => t("figures.metres", { n })],
  ] as const;
  for (const [key, say] of counts) {
    const change = (now[key] ?? 0) - (first[key] ?? 0);
    if (change !== 0) return signed(t, change, say);
  }
  return t("progress.same");
}

/** An amount of weight lifted, in tonnes or tons: whole from 10, one decimal under it. */
export function roundLifted(amount: number): number {
  const factor = amount < 10 ? 10 : 1;
  return Math.round(amount * factor) / factor;
}

/** "6.4 tonnes", "1 tonne", "163 tons". `amount` is rounded already. */
export function liftedWords(t: TFunction, amount: number, units: Units, locale: string): string {
  const said = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(amount);
  return t(`progress.lifted_${units}`, { count: amount, amount: said });
}

/** Why a lift's weight is not to go up (spec §5.3). Pain is named only with health consent. */
export function heldSentence(t: TFunction, held: "pain" | "deload", consent: boolean): string | null {
  if (held === "deload") return t("workout.held_deload");
  return consent ? t("workout.held_pain") : null;
}

/** "80", "22.5": the number lettered on a plate under 110 px, and in "to the 80". */
export function plateNumber(value: string, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(value));
}
