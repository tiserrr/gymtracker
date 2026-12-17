// The week line on Today (spec redesign §3): what is done this week and what comes next, for
// example "Day A done. Day C is Friday." A part with nothing to say is left out. A plan without
// weekdays only counts: "2 workouts this week". The word "missed" is never used.
import type { TFunction } from "i18next";

import type { Today } from "../../api/queries";

/** The weekday of a calendar date ("2026-12-18" -> "Friday"), whatever the device's zone. */
export function dayName(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

/** A plan's weekday (0 = Monday) by name. */
export function weekdayName(weekday: number, locale: string): string {
  // 1 January 2024 is a Monday; any Monday would do.
  return dayName(`2024-01-0${1 + weekday}`, locale);
}

/** "Day A", "Day A and Day B", "Day A, Day B and Day C". */
function listNames(t: TFunction, names: string[]): string {
  const last = names.at(-1)!;
  if (names.length === 1) return last;
  const rest = names.slice(0, -1).reduce((a, b) => t("today.week.comma", { a, b }));
  return t("today.week.and", { a: rest, b: last });
}

export function weekLine(t: TFunction, today: Today, locale: string): string | null {
  if (!today.plan_id) return null;
  // A rotation has no dates, so nothing comes "next" on a day: count the week instead.
  if (!today.next) {
    return today.done_this_week > 0
      ? t("today.week.count", { count: today.done_this_week })
      : null;
  }

  const parts: string[] = [];
  const offered = today.workouts[0];
  if (offered?.reason === "waiting") parts.push(t("today.week.ready"));

  const done = today.week.filter((w) => w.state === "done").map((w) => w.name);
  if (done.length > 0) parts.push(t("today.week.done", { names: listNames(t, done) }));

  // With nothing offered the next workout is already the title, so it is not repeated here.
  const next = today.week.find((w) => w.workout_id === today.next!.workout_id);
  if (offered && next && today.next.date) {
    parts.push(t("today.week.next", { name: next.name, day: dayName(today.next.date, locale) }));
  }
  return parts.length > 0 ? parts.join(" ") : null;
}
