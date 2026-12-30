// What an agent is called, when it was last there and what it did, in plain words. An agent's name
// is a stranger's choice: it is only ever text, and never says that we vouch for it.
import type { TFunction } from "i18next";

import type { ActivityLine, Connection } from "../../api/agents";
import { britishEnglish, calendarDay, formatDayMonth, notThisYear } from "../../components/charts/dates";
import type { Units } from "../../lib/units";
import { userDate } from "../../offline/today";
import en from "../../i18n/en.json";
import { PERMISSIONS, withWords } from "../connect/permissions";
import { capitalised, changedPlaces, type ChangeLine, lineInSentence } from "../plan/changeWords";
import { slugWords } from "../plan/format";
import { dayIn } from "../today/offlineToday";

/** Everything the words depend on beside the line. */
export interface Reader {
  t: TFunction;
  locale: string;
  zone: string;
  units: Units;
}

export const agentName = (t: TFunction, name: string | null) => name ?? t("agents.no_name");

/** "Read history, edit plans, log workouts". */
export function mayDo(t: TFunction, scopes: Connection["scopes"], locale: string): string {
  return capitalised(withWords(scopes).map((scope) => t(`agents.may.${PERMISSIONS[scope]}`)).join(", "), locale);
}

// ---- When

export function clock(at: string, { locale, zone }: Reader): string {
  return new Intl.DateTimeFormat(britishEnglish(locale), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  }).format(new Date(at));
}

const dayMonth = (day: string, locale: string) =>
  formatDayMonth(calendarDay(day), locale, notThisYear(calendarDay(day)));

/** When, as it goes into a sentence: "today", "yesterday", "9 December". */
export function sinceDay(at: string, { t, zone, locale }: Reader): string {
  const day = dayIn(zone, Date.parse(at));
  return nearDay(t, day) ?? dayMonth(day, locale);
}

const dayBefore = (day: string) =>
  new Date(calendarDay(day).getTime() - 86_400_000).toISOString().slice(0, 10);

/** "today", "yesterday", or null for any other day. */
function nearDay(t: TFunction, day: string): string | null {
  const today = userDate();
  if (day === today) return t("agents.today");
  return day === dayBefore(today) ? t("agents.yesterday") : null;
}

/** "Today, 14:10", "13 December, 10:05". */
export function moment(at: string, reader: Reader): string {
  const { t, zone, locale } = reader;
  const day = dayIn(zone, Date.parse(at));
  const said = nearDay(t, day) ?? dayMonth(day, locale);
  return t("agents.at", { day: capitalised(said, locale), time: clock(at, reader) });
}

/** "Last used today, 14:10", "Signed out. Last used 9 December". */
export function lastUsed(agent: Pick<Connection, "last_used_at" | "signed_in">, reader: Reader): string {
  const used = usedLast(agent.last_used_at, reader);
  return agent.signed_in ? used : reader.t("agents.sentences", { a: reader.t("agents.signed_out"), b: used });
}

function usedLast(at: string | null, reader: Reader): string {
  const { t, zone, locale } = reader;
  if (at === null) return t("agents.not_used");
  const day = dayIn(zone, Date.parse(at));
  const near = nearDay(t, day);
  const when = near ? t("agents.at", { day: near, time: clock(at, reader) }) : dayMonth(day, locale);
  return t("agents.last_used", { when });
}

export const connectedOn = (at: string, { t, zone, locale }: Reader) =>
  t("agents.connected_on", { date: dayMonth(dayIn(zone, Date.parse(at)), locale) });

/** The heading over a day's lines: "Today", "Sunday, 13 December". */
export function dayHeading(day: string, { t, locale }: Reader): string {
  const near = nearDay(t, day);
  if (near) return capitalised(near, locale);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(calendarDay(day));
  return `${weekday}, ${dayMonth(day, locale)}`;
}

export interface Day {
  day: string;
  lines: ActivityLine[];
}

/** The lines under the day each was done, in the person's time zone. */
export function byDay(lines: ActivityLine[], zone: string): Day[] {
  const days: Day[] = [];
  for (const line of lines) {
    const day = dayIn(zone, Date.parse(line.at));
    const last = days.at(-1);
    if (last?.day === day) last.lines.push(line);
    else days.push({ day, lines: [line] });
  }
  return days;
}

// ---- What

// `update_about_you` says "sent answers" also when nothing was saved, and never which: a
// difference would hint that somebody mentioned a health problem.
type Tool = keyof typeof en.agents.tools;
const TOOLS: Record<Tool, object> = en.agents.tools;
const isTool = (name: string): name is Tool => Object.hasOwn(TOOLS, name);

type Reading = { [T in Tool]: (typeof en.agents.tools)[T] extends { reads: string } ? T : never }[Tool];
type Making = Exclude<Tool, Reading>;
type MayMakeNothing = "create_plan" | "undo_plan_change" | "log_workout";
/** What says most about the person comes first. */
const READING: Reading[] = [
  "get_plan",
  "list_plan_changes",
  "get_workout_history",
  "get_exercise_progress",
  "search_exercises",
  "get_exercise",
  "get_profile",
];
/** The guide is ours, not the person's, so it is not among what was read of theirs. */
const GUIDE = "get_coaching_guide";
const reads = (tool: string): tool is Reading => (READING as string[]).includes(tool);
const mayMakeNothing = (tool: Making): tool is MayMakeNothing => "nothing_made" in TOOLS[tool];

/** "read your plan, workouts and progress". */
function whatItRead(tools: string[], { t, locale }: Reader): string {
  const things = new Set(READING.filter((tool) => tools.includes(tool)).map((tool) => t(`agents.tools.${tool}.reads`)));
  if (tools.every((tool) => tool === "search_exercises" || tool === "get_exercise"))
    return t("agents.line.looked_up");
  const what = new Intl.ListFormat(britishEnglish(locale)).format(things);
  return t("agents.line.read", { what });
}

/** What the agent did, to go after its name: "changed Friday", "tried to log a workout". */
function did(line: ActivityLine, reader: Reader): string {
  const { t, locale } = reader;
  const known = line.tools.filter(isTool);
  // The newest tool this version of the app has no words for: it still says that it was here.
  if (known.length === 0)
    return t(line.error_code ? "agents.line.unknown_tried" : "agents.line.unknown_did");
  if (line.error_code) return t(`agents.tools.${READING.find((tool) => known.includes(tool)) ?? known[0]!}.tried`);
  if (known.some(reads)) return whatItRead(known, reader);
  // Beside something that was made, the guide is not worth saying either.
  const tool = (known.find((name) => name !== GUIDE) ?? known[0]) as Making;
  if (line.change?.kind === "changed")
    return t("agents.line.changed", { what: changedPlaces(t, line.change, locale) });
  if (line.workout) return t("agents.line.logged", { workout: line.workout.name });
  if (!line.made_something && mayMakeNothing(tool)) return t(`agents.tools.${tool}.nothing_made`);
  if (tool === "create_exercise") return t("agents.tools.create_exercise.did", { count: line.calls });
  return t(`agents.tools.${tool}.did`);
}

type ShownExercise = NonNullable<ActivityLine["change"]>["exercises"][number];

/** What an exercise that came with a change is called. One no longer in the library: its slug. */
export const exerciseIn = (exercises: ShownExercise[]) => (slug: string) => {
  const found = exercises.find((exercise) => exercise.slug === slug);
  return found ? { name: found.name, own: found.is_custom } : { name: slugWords(slug), own: false };
};

/** The first thing that changed, and how many more there are. */
function firstChange(lines: ChangeLine[], exercises: ShownExercise[], { t, units, locale }: Reader) {
  const [first] = lines;
  if (!first) return null;
  const hidden = lines.find((line) => line.key === "more")?.values?.count;
  const count = lines.length - 1 + (hidden ? Number(hidden) - 1 : 0);
  const said = lineInSentence(first, { t, exercise: exerciseIn(exercises), units, locale });
  return count > 0 ? t("agents.line.first_of", { first: said, count }) : said;
}

/** Why it did not work, or what more there is to say about it. */
function more(line: ActivityLine, reader: Reader): string | null {
  const { t, locale, zone } = reader;
  if (line.error_code === "missing_permission") return t("agents.line.not_allowed");
  if (line.error_code?.endsWith("not_found")) return t("agents.line.not_found");
  if (line.error_code) {
    const read = line.tools.some((tool) => reads(tool) || tool === GUIDE);
    return t(read ? "agents.line.read_failed" : "agents.line.failed");
  }
  if (line.workout) {
    const sets = t("wall.sets", { count: line.workout.blocks.length });
    if (line.workout.date === dayIn(zone, Date.parse(line.at))) return sets;
    return t("agents.line.logged_on", { sets, day: dayMonth(line.workout.date, locale) });
  }
  if (line.change) {
    const said = firstChange(line.change.lines, line.change.exercises, reader);
    if (said) return said;
  }
  // Also when only the way to it is gone: that is why the line leads nowhere.
  if (line.made_something && (!line.change || line.change.plan_id === null))
    return t(line.tools.includes("log_workout") ? "agents.line.workout_gone" : "agents.line.plan_gone");
  return null;
}

/** One line of activity. `who` is left out on the agent's own page. */
export function activityWords(line: ActivityLine, reader: Reader, who?: string) {
  const { t, locale } = reader;
  const what = did(line, reader);
  const time = clock(line.at, reader);
  const about = more(line, reader);
  return {
    title: who === undefined ? capitalised(what, locale) : t("agents.line.by", { name: who, did: what }),
    detail: about ? t("agents.line.detail", { what: about, time }) : time,
  };
}

/** The exercises whose pictures say most: those that are in the plan now, in the order named. */
export function picturesOf({ change }: ActivityLine) {
  if (!change) return [];
  const gone = new Set(
    change.lines.flatMap(({ key, exercises }) => (key === "exercise_swapped" ? exercises!.slice(0, 1) : [])),
  );
  return change.exercises.filter(({ slug }) => !gone.has(slug));
}
