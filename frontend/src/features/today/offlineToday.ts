// Today without signal (spec redesign §3 "Offline", §1: one "to go" everywhere). Pure functions of
// what the phone keeps; reading and keeping it is `offline/today.ts`.
//
//   offlineToday   the kept answer on its own day; on any other day only the plan's workouts, to
//                  choose from: yesterday's workout is never called today's
//   withoutGone    an answer that counts a workout since reopened or deleted here
//   withFinished   marks what was finished on this phone since the answer, by the rules of
//                  `backend/src/gymtracker/training/week.py`
//   chooseGoals    which plate Today shows and which are nearly yours: the same rules as
//                  `backend/src/gymtracker/progress/goals.py`, both run `fixtures/today-cases.json`
//   foldIntoBoard  Today's figures with the workouts the server's answer cannot count yet
//
// The goals are worked out from the marks in the kept prepared workouts, with `weightGoal`: the
// numbers and the function the plate on Lift uses, so both say the same "to go".
import type { components } from "../../api/schema";
import type { Marks } from "../../lib/bests";
import { type Goal, milestoneGoal, weightGoal } from "../../lib/plates";
import type { Units } from "../../lib/units";
import { type Fold, type Plate, plannedSlugs, withStack } from "../workout/rewards";
import type { PreparedWorkout } from "../workout/workoutMachine";

type Schemas = components["schemas"];
export type Today = Schemas["Today"];
export type Board = Schemas["Board"];
export type LiftGoal = Schemas["LiftGoal"];
export type WonPlate = Schemas["WonPlate"];
type WeekWorkout = Today["week"][number];

// ---- Calendar days ("2026-12-18"), counted in UTC so that no clock change moves them

/** The calendar day of an instant in a time zone. */
export function dayIn(timeZone: string, at: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The Monday of the week a day is in. */
export function mondayOf(day: string): string {
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

// ---- The workouts

/** The plan's workouts to choose from, without a word on which is today's, done or next. */
const listOnly = (today: Today): Today => ({
  ...today,
  workouts: [],
  week: today.week.map((w) => ({ ...w, state: "open", done_on: null })),
  next: null,
});

/**
 * An answer without the sessions `gone` since: reopened or deleted on this phone. They leave the
 * count. What their day was before (waiting? not yet followed?) the answer does not say, so if it
 * counted any of them it only lists the workouts, until the next answer.
 */
export function withoutGone(today: Today, gone: string[]): Today {
  const counted = gone.filter((id) => countsIn(today, id));
  if (counted.length === 0) return today;
  const done_sessions = today.done_sessions.filter((id) => !counted.includes(id));
  const taken = today.done_sessions.length - done_sessions.length;
  return { ...listOnly(today), done_sessions, done_this_week: today.done_this_week - taken };
}

/** Whether the answer counts this session, by the ids it names. */
export function countsIn(today: Today, sessionId: string): boolean {
  return today.done_sessions.includes(sessionId) || today.rotated_from?.session_id === sessionId;
}

/**
 * The kept answer for `date`. On another day than its own, what it said about "today", "waiting"
 * and "next" no longer holds: it offers nothing, and the week only lists the plan's workouts.
 */
export function offlineToday(kept: { date: string; today: Today }, date: string): Today {
  const { today } = kept;
  if (kept.date === date) return today;
  return {
    ...listOnly(today),
    done_this_week: mondayOf(kept.date) === mondayOf(date) ? today.done_this_week : 0,
  };
}

/** A workout finished on this phone that the kept Today answer does not count. */
export interface FinishedToday {
  sessionId: string;
  planId: string | null;
  workoutId: string;
  startedAt: number;
}

const offer = (w: WeekWorkout, reason: Today["workouts"][number]["reason"]) => ({
  workout_id: w.workout_id,
  name: w.name,
  predicted_s: w.predicted_s,
  reason,
});

/** What a plan with weekdays (at least one workout has one) offers, from the states of its week. */
function offered(week: WeekWorkout[], date: string): Pick<Today, "workouts" | "next"> {
  // The sort keeps the plan's order on equal days, as the server does.
  const dated = week
    .flatMap((w) => (w.weekday === null ? [] : [{ w, weekday: w.weekday }]))
    .sort((a, b) => a.weekday - b.weekday);
  const having = (state: WeekWorkout["state"]) => dated.filter(({ w }) => w.state === state);
  const todays = having("today").map(({ w }) => offer(w, "weekday"));
  const waiting = having("waiting").map(({ w }) => offer(w, "waiting"));
  const upcoming = having("upcoming")[0];
  const next = upcoming ?? dated[0]!; // none left this week: the first of the next one
  return {
    workouts: todays.length > 0 ? todays : waiting.slice(0, 1),
    next: {
      workout_id: next.w.workout_id,
      date: addDays(mondayOf(date), next.weekday + (upcoming ? 0 : 7)),
    },
  };
}

/** `today` (the answer for `date`) with the workouts finished on this phone since. */
export function withFinished(
  today: Today,
  finished: FinishedToday[],
  date: string,
  timeZone: string,
): Today {
  const monday = mondayOf(date);
  const thisWeek = [...finished]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((f) => ({ ...f, day: dayIn(timeZone, f.startedAt) }))
    .filter((f) => f.day >= monday && f.day < addDays(monday, 7));
  const ids = new Set(finished.map((f) => f.sessionId));
  const active = today.active_session_id;
  const after: Today = {
    ...today,
    active_session_id: active !== null && ids.has(active) ? null : active,
    done_this_week: today.done_this_week + thisWeek.length,
  };

  // A rotation has no days: it goes on from the workout started last, whatever week that was in.
  if (today.workouts[0]?.reason === "next_in_rotation") {
    const last = latest([
      ...finished.filter((f) => f.planId === today.plan_id),
      ...rotatedFrom(today),
    ]);
    if (!last || !("workoutId" in last)) return after; // the answer's own is still the last
    // As the server: a workout that has left the plan is at -1, so the first one is next.
    const at = today.week.findIndex((w) => w.workout_id === last.workoutId);
    const next = today.week[(at + 1) % today.week.length]!;
    return { ...after, workouts: [offer(next, "next_in_rotation")] };
  }

  const mine = thisWeek.filter((f) => f.planId === today.plan_id);
  if (mine.length === 0) return after;
  const doneOn = new Map(mine.map((f) => [f.workoutId, f.day])); // the latest day wins
  const week = today.week.map((w): WeekWorkout => {
    const day = doneOn.get(w.workout_id);
    if (day === undefined || (w.done_on !== null && w.done_on > day)) return w;
    return { ...w, state: "done", done_on: day };
  });
  // Without a next workout this answer only lists the workouts: nothing is offered.
  return { ...after, week, ...(today.next ? offered(week, date) : {}) };
}

type Started = Pick<FinishedToday, "sessionId" | "startedAt">;

const rotatedFrom = ({ rotated_from: from }: Today): Started[] =>
  from ? [{ sessionId: from.session_id, startedAt: Date.parse(from.started_at) }] : [];

/** The one started last; of two at the same moment the higher id (`_last_finished` in today.py). */
function latest(sessions: (FinishedToday | Started)[]): FinishedToday | Started | undefined {
  return [...sessions]
    .sort((a, b) => a.startedAt - b.startedAt || (a.sessionId < b.sessionId ? -1 : 1))
    .at(-1);
}

// ---- The goals

const NEARLY_FROM = 0.5; // "at least half way"
const NEARLY_AT_MOST = 3;

function liftGoal(goal: Goal, slug: string | null, name: string | null): LiftGoal {
  return {
    slug,
    name,
    family: goal.family,
    next: String(goal.next),
    now: String(goal.now),
    to_go: String(goal.toGo),
    fraction: goal.fraction,
  };
}

/**
 * The goal and the "nearly yours" list, as `choose_goals` on the server. `today` are the slugs
 * of the workout shown, in its order (the earlier lift wins a tie); `held` those whose weight is
 * not to go up; `workouts` the number done. No lift qualifies: the next workouts plate. On a tie
 * Nearly keeps the order of `lifts`.
 */
export function chooseGoals(
  lifts: LiftGoal[],
  today: string[],
  held: Set<string>,
  workouts: number,
): { goal: LiftGoal; nearly: LiftGoal[] } {
  const open = lifts.filter((lift) => !held.has(lift.slug!));
  let best: LiftGoal | null = null;
  for (const slug of today) {
    const lift = open.find((l) => l.slug === slug);
    if (lift && (best === null || lift.fraction > best.fraction)) best = lift;
  }
  const goal = best ?? liftGoal(milestoneGoal("workouts", workouts), null, null);
  const nearly = open
    .filter((lift) => lift.slug !== goal.slug && lift.fraction >= NEARLY_FROM)
    .sort((a, b) => b.fraction - a.fraction)
    .slice(0, NEARLY_AT_MOST);
  return { goal, nearly };
}

// ---- The board

/** As the server sends them (`STACKS` and `PLATES` in `today_board.py`). */
const BOARD_STACKS = 6;
const BOARD_PLATES = 24;
const SAME_DAY: Record<WonPlate["family"], number> = { weight: 0, workouts: 1, lifted: 2 };

/** What a finished workout adds to the board: its sets and stack, and the plates Finish showed. */
export interface BoardFold {
  fold: Fold;
  plates: Plate[];
}

export interface BoardView {
  units: Units;
  /** The user's, for the day of a workout. */
  timeZone: string;
  /** The workout Today shows; null: none. */
  workoutId: string | null;
}

/** The lifts of a prepared workout (planned, then their substitutes) with their marks. */
function liftsOf(prepared: PreparedWorkout) {
  const slugs = plannedSlugs(prepared);
  const planned: { slug: string; name: string | null; equipment: string; marks: Marks | null }[] =
    [];
  const others: typeof planned = [];
  for (const item of prepared.items) {
    const slug = slugs.get(item.item_id);
    const { name = null, equipment = "" } = item.exercise ?? {};
    if (slug !== undefined) planned.push({ slug, name, equipment, marks: item.marks });
    for (const sub of item.substitutes) {
      const marks = item.substitute_marks[sub.slug] ?? null;
      others.push({ slug: sub.slug, name: sub.name, equipment: sub.equipment, marks });
    }
  }
  return [...others, ...planned];
}

/**
 * The planned slugs held for pain (spec §5.3). Not those of a lighter week (`HELD` has both): that
 * holds every lift, but only while it lasts, and a copy may be from one that is over.
 */
function heldForPain(prepared: PreparedWorkout): string[] {
  const slugs = plannedSlugs(prepared);
  return prepared.items
    .filter((item) => item.suggestion.reason === "hold_pain")
    .flatMap((item) => slugs.get(item.item_id) ?? []);
}

const plateKey = (plate: WonPlate) => `${plate.family}|${plate.slug}|${Number(plate.value)}`;

/** The board's plates with those of the folds, each once, in the server's order. */
function withPlates(board: Board, folds: BoardFold[], timeZone: string) {
  const plates = [...board.plates];
  const known = new Set(plates.map(plateKey));
  for (const { fold, plates: won } of folds) {
    for (const { family, value, slug, name } of won) {
      const plate: WonPlate = {
        family,
        value: String(value),
        slug,
        name: name === slug ? null : name, // a lift gone from the library has no name
        won_on: dayIn(timeZone, fold.startedAt),
      };
      if (!known.has(plateKey(plate))) plates.push(plate);
      known.add(plateKey(plate));
    }
  }
  const added = plates.length - board.plates.length;
  plates.sort(
    (a, b) =>
      b.won_on.localeCompare(a.won_on) ||
      SAME_DAY[a.family] - SAME_DAY[b.family] ||
      Number(b.value) - Number(a.value),
  );
  return { plates: plates.slice(0, BOARD_PLATES), plates_total: board.plates_total + added };
}

/**
 * The board with the finished workouts it does not count (`uncounted`): each adds its stack and its
 * plates, and the goals are worked out again. `prepared` are the kept prepared workouts, with the
 * same workouts folded in, the oldest answer first: a lift in several takes the newest marks,
 * and the shown workout's own above all, because Lift starts from those. A lift the server sent
 * that is in none of them stays as it was.
 *
 * Without the shown workout's copy, or while its totals are not known (kept by an older version,
 * offline/upgrade.ts), nothing can be worked out and the board stays as it was.
 */
export function foldIntoBoard(
  board: Board,
  uncounted: BoardFold[],
  prepared: PreparedWorkout[],
  { units, timeZone, workoutId }: BoardView,
): Board {
  const known = prepared.filter((p) => p.totals !== null);
  const shown = known.find((p) => p.session_template.workout.id === workoutId);
  const base = workoutId === null ? known.at(-1) : shown;
  if (!base) return board;

  // The server's own first: they keep its order when two are equally near.
  const lifts = new Map<string, LiftGoal>();
  for (const lift of [...board.nearly, board.goal]) if (lift.slug) lifts.set(lift.slug, lift);
  for (const workout of shown ? [...known, shown] : known) {
    for (const { slug, name, equipment, marks } of liftsOf(workout)) {
      const goal = marks && weightGoal(marks, equipment, units);
      if (goal) lifts.set(slug, liftGoal(goal, slug, name));
    }
  }

  // A lift held for pain in any kept workout is quiet: the list holds lifts of all of them (spec
  // §5.3). Whether the week is lighter only `base` says.
  const held = new Set(base.deload_week ? lifts.keys() : known.flatMap(heldForPain));
  const today = shown ? [...plannedSlugs(shown).values()] : [];
  const folds = [...uncounted].sort((a, b) => a.fold.startedAt - b.fold.startedAt);
  const stacks = folds.reduce(
    (all, { fold }) =>
      fold.stack
        ? withStack(all, { ...fold.stack, date: dayIn(timeZone, fold.startedAt) })
        : all,
    board.stacks,
  );
  return {
    ...chooseGoals([...lifts.values()], today, held, base.totals!.workouts),
    // By day: a workout that waited long to be sent goes where it belongs.
    stacks: [...stacks].sort((a, b) => a.date.localeCompare(b.date)).slice(-BOARD_STACKS),
    ...withPlates(board, folds, timeZone),
  };
}
