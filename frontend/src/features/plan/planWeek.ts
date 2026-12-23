// "Week 12": Mondays since the plan was followed, this week included (spec §7). Both days are
// calendar dates in the user's zone, counted in UTC, so a clock change cannot shorten a week.
import { dayIn, mondayOf } from "../today/offlineToday";

const WEEK_MS = 7 * 86_400_000;

/** `today` is the user's date ("2026-12-16"); null for a plan that was never followed. */
export function planWeek(followedSince: string | null, today: string, zone: string): number | null {
  if (!followedSince) return null;
  const monday = (day: string) => Date.parse(mondayOf(day));
  const started = dayIn(zone, Date.parse(followedSince));
  // At least 1: a device a little behind the server is still in the first week.
  return Math.max(1, Math.round((monday(today) - monday(started)) / WEEK_MS) + 1);
}
