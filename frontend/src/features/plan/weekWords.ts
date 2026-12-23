// The words above a plan's week and its days (pictures week-*): "Week 12. 14 to 20 December",
// "Monday, done. 62 min". What is done and what is today comes from Today's answer.
import type { TFunction } from "i18next";

import type { Today } from "../../api/queries";
import { roundedMinutes } from "../../lib/time";
import { mondayOf } from "../today/offlineToday";
import { capitalised } from "../today/workoutList";
import { weekdayName } from "./format";
import { planWeek } from "./planWeek";

type DayState = Today["week"][number]["state"];

/** "14 to 20 December", "28 December to 3 January": Monday to Sunday around `today`. */
export function weekRange(t: TFunction, today: string, locale: string): string {
  const monday = new Date(mondayOf(today));
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  // The app's English puts the day first, as the pictures do.
  const written = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const sameMonth = monday.getUTCMonth() === sunday.getUTCMonth();
  return t("plan.week_range", {
    from: sameMonth ? monday.getUTCDate() : written.format(monday),
    to: written.format(sunday),
  });
}

interface PlanFacts {
  is_active: boolean;
  followed_since: string | null;
  schedule: string;
  /** How many workouts it has. */
  workouts: number;
}

/** The line under the plan's name: which week it is, or for a plan not followed how often. */
export function weekWords(
  t: TFunction,
  plan: PlanFacts,
  today: string,
  zone: string,
  locale: string,
): string {
  if (!plan.is_active) {
    return t(plan.schedule === "rotation" ? "plan.in_rotation" : "plan.a_week", {
      count: plan.workouts,
    });
  }
  const range = weekRange(t, today, locale);
  const week = planWeek(plan.followed_since, today, zone);
  return week === null ? range : t("plan.day_line", { day: t("plan.week_n", { week }), rest: range });
}

/** What Today says of each workout, for the plan it is about; empty for any other. */
export function dayStates(today: Today | undefined, planId: string): Map<string, DayState> {
  if (today?.plan_id !== planId) return new Map();
  return new Map(today.week.map((workout) => [workout.workout_id, workout.state]));
}

interface DayFacts {
  weekday: number | null | undefined;
  state: DayState | undefined;
  /** Predicted; 0 for a workout with nothing in it. */
  seconds: number;
}

/** The line under a day's name; `long` writes the minutes out, as the phone does. */
export function dayWords(t: TFunction, day: DayFacts, locale: string, long = false): string {
  const name = typeof day.weekday === "number" ? weekdayName(day.weekday, locale) : "";
  let state = "";
  if (day.state === "done") state = t("plan.day_done");
  else if (day.state === "today") state = t("plan.day_today");
  const when = name && state ? t("today.week.comma", { a: name, b: state }) : capitalised(name || state);
  if (day.seconds <= 0) return when;
  const time = t(long ? "today.about_minutes" : "figures.minutes", {
    count: roundedMinutes(day.seconds),
  });
  return when ? t("plan.day_line", { day: when, rest: time }) : time;
}
