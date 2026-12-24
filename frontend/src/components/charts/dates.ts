// Chart dates are calendar days ("2026-10-07" from the API, read as midnight UTC), so they are
// formatted in UTC: the day never shifts with the device's time zone.
import { userDate } from "../../offline/today";

/** "2026-10-07" -> a Date at midnight UTC that day. */
export function calendarDay(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

/** A day in a sentence: "9 December". English is written the British way, day first. */
export function formatDayMonth(date: Date, locale: string, withYear = false): string {
  return new Intl.DateTimeFormat(locale.startsWith("en") ? "en-GB" : locale, {
    day: "numeric",
    month: "long",
    year: withYear ? "numeric" : undefined,
    timeZone: "UTC",
  }).format(date);
}

/** A day under a chart: "28 Sep". */
export function formatShortDay(date: Date, locale: string, withYear = false): string {
  const format = new Intl.DateTimeFormat(locale.startsWith("en") ? "en" : locale, {
    day: "numeric",
    month: "short",
    year: withYear ? "numeric" : undefined,
    timeZone: "UTC",
  });
  if (!locale.startsWith("en")) return format.format(date);
  // British English puts the day first but writes "Sept"; the design writes "Sep".
  const parts = format.formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return [part("day"), part("month"), part("year")].filter(Boolean).join(" ");
}

/** Whether a day has to say its year: it is not the one of today, in the person's time zone. */
export function notThisYear(day: Date): boolean {
  return day.getUTCFullYear() !== Number(userDate().slice(0, 4));
}

/** Whether the days lie in more than one year, so that each has to say its own. */
export function severalYears(days: Date[]): boolean {
  return new Set(days.map((day) => day.getUTCFullYear())).size > 1;
}
