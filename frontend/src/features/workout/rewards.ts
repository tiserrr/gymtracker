// What a set earned (spec §4.1, §4.2, §4.4, §5; ADR 0005): plates, blocks and personal bests,
// worked out on the phone from the prepared workout and the sets logged so far, so the reward
// needs no signal. Everything here is a pure function of the workout state; nothing is stored.
//
// The prepared workout says where each lift stood before today: its marks (start, best per
// side, sessions), the user's totals and the last stacks. Today's live working sets are added
// on top with the same rules as the server (`lib/bests.ts`, `lib/plates.ts`):
//
//   sinceLastRest  the round the rest belongs to: a superset's members, both sides of a set.
//                  Between them there is no rest, so their reward waits for the round's rest.
//   sessionReward  the whole workout, for Finish (after the last set there is no rest).
//   liftPlate      the plate on Lift: the next plate, `work` (sets done) or `plain` (held).
//
// `totals: null` means a prepared workout kept by an older version (offline/upgrade.ts): what
// was won before is not known, so there is no goal, plate or record until the server answers.
//
// The last part folds a finished workout into a prepared one (`foldOf`, `withFolds`), so the
// next workout without signal starts from this one's marks. Storing that is `foldSaved`'s
// job (workoutStore.ts); here it is plain data in, data out.
import type { components } from "../../api/schema";
import { addSession, type Marks, recordIds, type SetFact, withLive } from "../../lib/bests";
import {
  type Goal,
  lifted,
  milestoneGoal,
  milestonesBetween,
  weightGoal,
  weightPlatesBetween,
} from "../../lib/plates";
import { toDisplay, type Units } from "../../lib/units";
import type { ListedExercise } from "./exerciseList";
import {
  type LoggedSet,
  liveSets,
  type PreparedWorkout,
  type SetValues,
  type StepView,
  stepKey,
  type WorkoutState,
} from "./workoutMachine";

export type Stack = components["schemas"]["Stack"];

/** A plate won: a weight on a lift (with its slug and name), or a workouts or lifted milestone. */
export interface Plate {
  family: Goal["family"];
  value: number;
  slug: string | null;
  name: string | null;
}

export interface Reward {
  /** Highest first: weight plates by fraction of the lift's start, then workouts, then lifted. */
  plates: Plate[];
  /** The goal to show after, and the same goal before (for the ring growing). */
  goal: Goal | null;
  goalBefore: Goal | null;
  /** One per working set in the order done (both sides of a set are one); true: a best. */
  blocks: boolean[];
  /** Ids of the personal-best sets among them. */
  records: string[];
}

export type PlateView =
  | { kind: "next"; goal: Goal }
  | { kind: "plain" }
  | { kind: "work"; done: number; total: number };

/** Reasons a weight was held (spec §5.3): such a lift has no goal. */
export const HELD: ReadonlySet<string> = new Set(["hold_pain", "deload"]);
/** The stacks a prepared workout carries, as the server sends them. */
const STACKS = 5;
const NOTHING: Reward = { plates: [], goal: null, goalBefore: null, blocks: [], records: [] };

// --- Weights as whole thousandths of a kilo -------------------------------------------------

/** "9950.5" -> 9950500. Decimal strings as the API sends them (3 decimals at most). */
function milliKg(kg: string): number {
  const [whole, fraction = ""] = kg.split(".");
  return Number(whole) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3));
}

/** 9950500 -> "9950.500": a plain decimal string, never exponent notation (for `lifted`). */
function kgOfMilli(milli: number): string {
  return `${Math.floor(milli / 1000)}.${String(milli % 1000).padStart(3, "0")}`;
}

/** Weight × reps as typed, over the sets with weight and reps (both halves of a side count). */
function volumeMilli(sets: LoggedSet[]): number {
  let total = 0;
  for (const set of sets) {
    const milli = set.kg === null ? 0 : milliKg(set.kg);
    if (milli > 0 && set.reps !== null && set.reps >= 1) total += milli * set.reps;
  }
  return total;
}

// --- The lifts of this workout --------------------------------------------------------------

interface Lift {
  slug: string;
  name: string;
  equipment: string;
  /** Before today; null: never done (or not known). */
  marks: Marks | null;
  held: boolean;
}

/**
 * Where a lift stood before today. A set counts for the exercise done (ADR row 14), so a slug is
 * looked up as a planned exercise first, then as a substitute. Unknown: no marks, no plates.
 */
function liftOf(state: WorkoutState, slug: string): Lift {
  for (const block of state.blocks) {
    for (const member of block.members) {
      const item = state.prepared.items[member.preparedIndex];
      if (!item) continue;
      if (member.plannedSlug === slug) {
        return {
          slug,
          name: item.exercise?.name ?? slug,
          equipment: item.exercise?.equipment ?? "",
          marks: item.marks,
          held: HELD.has(item.suggestion.reason),
        };
      }
      const substitute = item.substitutes.find((s) => s.slug === slug);
      if (substitute) {
        return {
          slug,
          name: substitute.name,
          equipment: substitute.equipment,
          marks: item.substitute_marks[slug] ?? null,
          held: substitute.held !== null,
        };
      }
    }
  }
  return { slug, name: slug, equipment: "", marks: null, held: false };
}

/** The sets that count: live working sets, in the order done (warm-ups never count). */
function workingSets(state: WorkoutState): LoggedSet[] {
  return liveSets(state).filter((set) => set.kind === "working");
}

function factOf(set: LoggedSet): SetFact {
  return {
    id: set.id,
    side: set.side,
    kg: set.kg,
    reps: set.reps,
    seconds: set.duration_s,
    meters: set.distance_m,
  };
}

function bySlug(sets: LoggedSet[]): Map<string, LoggedSet[]> {
  const found = new Map<string, LoggedSet[]>();
  for (const set of sets) found.set(set.slug, [...(found.get(set.slug) ?? []), set]);
  return found;
}

/** Both halves of a one-sided set share this key: they are one set and one block. */
const setKey = (set: LoggedSet) => `${set.itemId}|${set.setIndex}`;

/** One block per set, in the order done; brass when either half is a record. */
function blocksOf(sets: LoggedSet[], records: Set<string>): boolean[] {
  const blocks = new Map<string, boolean>();
  for (const set of sets) {
    blocks.set(setKey(set), (blocks.get(setKey(set)) ?? false) || records.has(set.id));
  }
  return [...blocks.values()];
}

/** The record sets of this session so far, over every lift (none while totals are unknown). */
function sessionRecords(state: WorkoutState, sets: LoggedSet[]): Set<string> {
  const records = new Set<string>();
  if (state.prepared.totals === null) return records;
  for (const [slug, lift] of bySlug(sets)) {
    for (const id of recordIds(liftOf(state, slug).marks, lift.map(factOf))) records.add(id);
  }
  return records;
}

// --- Rewards --------------------------------------------------------------------------------

interface Ranked {
  plate: Plate;
  rank: [number, number]; // family order, then larger first
}

/** The weight plates and goals of one lift, from `before` to `after` today's sets. */
function liftChange(lift: Lift, before: LoggedSet[], after: LoggedSet[], units: Units) {
  const from = withLive(lift.marks, before.map(factOf));
  const to = withLive(lift.marks, after.map(factOf));
  const plates = weightPlatesBetween(from, to, lift.equipment, units).map(
    (value): Ranked => ({
      plate: { family: "weight", value, slug: lift.slug, name: lift.name },
      rank: [0, -value / toDisplay(to.start_kg as string, units)],
    }),
  );
  const goal = lift.held ? null : weightGoal(to, lift.equipment, units);
  return { plates, goal, goalBefore: goal && weightGoal(from, lift.equipment, units) };
}

function milestonePlates(family: "workouts" | "lifted", before: number, after: number): Ranked[] {
  return milestonesBetween(family, before, after).map((value) => ({
    plate: { family, value, slug: null, name: null },
    rank: [family === "workouts" ? 1 : 2, -value],
  }));
}

/**
 * What `added` (some of this session's sets) earned on top of the rest of the session. The
 * goal is the lift among them nearest its next plate (not held); `workouts` is the count of
 * finished workouts before and after, and gives the goal when no lift has one.
 */
function reward(
  state: WorkoutState,
  added: LoggedSet[],
  units: Units,
  workouts: [number, number] | null,
): Reward {
  const totals = state.prepared.totals;
  const all = workingSets(state);
  const records = sessionRecords(state, all);
  const blocks = blocksOf(added, records);
  if (totals === null) return { ...NOTHING, blocks };

  const ids = new Set(added.map((set) => set.id));
  const before = all.filter((set) => !ids.has(set.id));
  const ranked: Ranked[] = [];
  let goal: Goal | null = null;
  let goalBefore: Goal | null = null;
  for (const slug of bySlug(added).keys()) {
    const lift = liftOf(state, slug);
    const mine = (sets: LoggedSet[]) => sets.filter((set) => set.slug === slug);
    const change = liftChange(lift, mine(before), mine(all), units);
    ranked.push(...change.plates);
    if (change.goal && (goal === null || change.goal.fraction > goal.fraction)) {
      goal = change.goal;
      goalBefore = change.goalBefore;
    }
  }
  if (workouts) {
    ranked.push(...milestonePlates("workouts", workouts[0], workouts[1]));
    if (goal === null) {
      goal = milestoneGoal("workouts", workouts[1]);
      goalBefore = milestoneGoal("workouts", workouts[0]);
    }
  }
  const base = milliKg(totals.volume_kg);
  const liftedBefore = lifted(kgOfMilli(base + volumeMilli(before)), units);
  const liftedAfter = lifted(kgOfMilli(base + volumeMilli(all)), units);
  ranked.push(...milestonePlates("lifted", liftedBefore, liftedAfter));
  ranked.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
  return {
    plates: ranked.map((r) => r.plate),
    goal,
    goalBefore,
    blocks,
    records: added.filter((set) => records.has(set.id)).map((set) => set.id),
  };
}

/**
 * The reward of the round the running rest belongs to: its live working sets (a superset's
 * members, both sides of a set). Nothing after a warm-up, and nothing while no rest runs: between superset exercises and
 * between sides the visuals wait for the round's rest, and after the last set for Finish.
 */
export function sinceLastRest(state: WorkoutState, units: Units): Reward {
  const rested = state.phase === "rest" && state.restSetId ? state.sets[state.restSetId] : null;
  // A warm-up's rest has no reward: warm-ups and working sets both count `setIndex` from 0.
  if (!rested || rested.kind !== "working") return NOTHING;
  const blockOf = (itemId: string) =>
    state.blocks.find((block) => block.members.some((m) => m.itemId === itemId));
  const round = workingSets(state).filter(
    (set) => blockOf(set.itemId) === blockOf(rested.itemId) && set.setIndex === rested.setIndex,
  );
  return reward(state, round, units, null);
}

/** The whole workout's reward, for Finish: it counts as one workout once it has a working set. */
export function sessionReward(state: WorkoutState, units: Units): Reward {
  const sets = workingSets(state);
  const before = state.prepared.totals?.workouts ?? 0;
  return reward(state, sets, units, [before, before + (sets.length > 0 ? 1 : 0)]);
}

/** Working sets done (both sides logged) of the whole workout, of those still to do or begun. */
export function setsDone(state: WorkoutState): { kind: "work"; done: number; total: number } {
  const logged = new Set(liveSets(state).map((set) => set.stepKey));
  let done = 0;
  let total = 0;
  for (const block of state.blocks) {
    for (const member of block.members) {
      for (const set of member.sets) {
        if (set.kind !== "working") continue;
        const keys = (set.sides.length ? set.sides : [null]).map((side) => stepKey(set, side));
        if (keys.every((key) => logged.has(key))) done += 1;
        if (!member.skipped || keys.some((key) => logged.has(key))) total += 1;
      }
    }
  }
  return { kind: "work", done, total };
}

/**
 * The plate on Lift (spec §4.1): `work` for warm-ups, for lifts without plates or without a
 * start yet, and while totals are not known; `plain` for a held lift; else the lift's next plate,
 * with today's sets counted.
 */
export function liftPlate(state: WorkoutState, step: StepView, units: Units): PlateView {
  if (step.kind === "warmup") return setsDone(state);
  const lift = liftOf(state, step.slug);
  if (lift.held) return { kind: "plain" };
  if (state.prepared.totals === null) return setsDone(state);
  const today = workingSets(state).filter((set) => set.slug === step.slug);
  const goal = weightGoal(withLive(lift.marks, today.map(factOf)), lift.equipment, units);
  return goal ? { kind: "next", goal } : setsDone(state);
}

// --- Better than last time (spec §5.5) -------------------------------------------------------

/** A set's figures as the server's `SetFigures` has them (the best of a session, spec §5.5). */
export interface Figures {
  kg: string | null;
  reps: number | null;
  seconds: number | null;
  meters: number | null;
}

/** Epley, kg × (1 + reps / 30) to 0.1 kg half up, in thousandths; one rep is the weight. */
function estimatedMax(kg: string, reps: number): number | null {
  const milli = milliKg(kg);
  if (reps < 1 || milli <= 0) return null;
  if (reps === 1) return milli;
  return Math.floor((milli * (30 + reps) + 1500) / 3000) * 100;
}

/** As the server's `best_figures`: weighted sets by estimated max, then reps, time, distance. */
function bestKey(figures: Figures): number[] {
  const estimate =
    figures.kg !== null && figures.reps !== null ? estimatedMax(figures.kg, figures.reps) : null;
  if (estimate !== null) return [1, estimate, 0, 0, 0];
  return [0, 0, figures.reps ?? 0, figures.seconds ?? 0, figures.meters ?? 0];
}

/** Whether `today` is better than `last` (spec §5.5); equal is not better. */
export function better(today: Figures, last: Figures): boolean {
  const a = bestKey(today);
  const b = bestKey(last);
  const differs = a.findIndex((value, i) => value !== b[i]);
  return differs >= 0 && a[differs]! > b[differs]!;
}

/** Whether the figures on screen beat last time's set with the same number (and side). */
export function beatsLast(step: StepView): boolean {
  if (!step.last) return false;
  return better(
    {
      kg: step.values.kg,
      reps: step.values.reps,
      seconds: step.values.duration_s,
      meters: step.values.distance_m,
    },
    {
      kg: step.last.kg,
      reps: step.last.reps,
      seconds: step.last.duration_s,
      meters: step.last.distance_m,
    },
  );
}

const figuresOf = (set: SetValues): Figures => ({
  kg: set.kg,
  reps: set.reps,
  seconds: set.duration_s,
  meters: set.distance_m,
});

/** The best of some sets (spec §5.5); the first one wins a tie, as on the server. */
export function bestSet<T extends SetValues>(sets: T[]): T | undefined {
  let best: T | undefined;
  for (const set of sets) if (!best || better(figuresOf(set), figuresOf(best))) best = set;
  return best;
}

/** A lift that beat last time on Finish: its best set last time and today. */
export interface Beaten {
  slug: string;
  name: string;
  last: Figures;
  today: Figures;
}

/**
 * Finish's "Beat last time" (spec §4.4, §5.5): each exercise of the workout whose best working
 * set today is better than the best set of its last session, in the order first done. An
 * exercise swapped in has no last time here (the prepared workout has the planned one's).
 */
export function beatLastTime(state: WorkoutState): Beaten[] {
  const byItem = new Map<string, LoggedSet[]>();
  for (const set of workingSets(state)) {
    const key = `${set.itemId}|${set.slug}`;
    byItem.set(key, [...(byItem.get(key) ?? []), set]);
  }
  const beaten: Beaten[] = [];
  for (const sets of byItem.values()) {
    const { itemId, slug } = sets[0]!;
    const member = state.blocks.flatMap((b) => b.members).find((m) => m.itemId === itemId);
    const lastSets =
      member?.plannedSlug === slug ? (state.prepared.items[member.preparedIndex]?.last?.sets ?? []) : [];
    const lastBest = bestSet(lastSets);
    const last = lastBest && figuresOf(lastBest);
    const today = figuresOf(bestSet(sets)!);
    if (last && better(today, last)) {
      beaten.push({ slug, name: liftOf(state, slug).name, last, today });
    }
  }
  return beaten;
}

// --- Stacks and folding ---------------------------------------------------------------------

/** This workout as a stack of blocks; null without a working set (it adds no stack). */
export function stackOf(state: WorkoutState): Stack | null {
  const sets = workingSets(state);
  if (sets.length === 0) return null;
  return {
    session_id: state.sessionId,
    // The device's calendar day; the server's own stack replaces it after the sync.
    date: new Intl.DateTimeFormat("en-CA").format(state.startedAt ?? state.sessionUpdatedAt),
    workout_name: state.prepared.session_template.workout.name,
    blocks: blocksOf(sets, sessionRecords(state, sets)),
  };
}

/** The stacks with `stack` in: in place of the same workout's, else added as the newest. */
export function withStack(stacks: Stack[], stack: Stack): Stack[] {
  const at = stacks.findIndex((s) => s.session_id === stack.session_id);
  return at < 0 ? [...stacks, stack] : stacks.map((s, i) => (i === at ? stack : s));
}

/** Finish's stacks: the prepared ones plus this workout. */
export function finishedStacks(state: WorkoutState): Stack[] {
  const stack = stackOf(state);
  return stack ? withStack(state.prepared.stacks, stack) : state.prepared.stacks;
}

/** What one finished workout adds to a prepared workout's marks, totals and stacks. */
export interface Fold {
  sessionId: string;
  /** Folds are added in this order, as the server would have counted them. */
  startedAt: number;
  /** Each lift's live working sets, in the order done. */
  lifts: Record<string, SetFact[]>;
  /** Working sets, both sides of a set counted once. */
  sets: number;
  volumeKg: string;
  /** Null without a working set: then it is no workout and adds nothing. */
  stack: Stack | null;
}

/** What sets add up to (spec §5.2): working sets, a set of two sides once, and their weight. */
export interface Amount {
  sets: number;
  volumeKg: string;
}

export function amountOf(live: LoggedSet[]): Amount {
  const sets = live.filter((set) => set.kind === "working");
  return { sets: new Set(sets.map(setKey)).size, volumeKg: kgOfMilli(volumeMilli(sets)) };
}

export function foldOf(state: WorkoutState): Fold {
  const sets = workingSets(state);
  return {
    sessionId: state.sessionId,
    startedAt: state.startedAt ?? state.sessionUpdatedAt,
    lifts: Object.fromEntries([...bySlug(sets)].map(([slug, lift]) => [slug, lift.map(factOf)])),
    ...amountOf(sets),
    stack: stackOf(state),
  };
}

/** Each plan item's exercise, from the workout itself (an item's `exercise` may be gone). */
export function plannedSlugs(prepared: PreparedWorkout): Map<string, string> {
  const slugs = new Map<string, string>();
  for (const section of prepared.session_template.workout.sections ?? []) {
    for (const item of section.items ?? []) {
      if (item.type === "exercise") slugs.set(item.id, item.exercise);
      else for (const member of item.members) slugs.set(member.id, member.exercise);
    }
  }
  return slugs;
}

const oldestFirst = (folds: Fold[]) => [...folds].sort((a, b) => a.startedAt - b.startedAt);

/** A lift's marks after these workouts (`oldestFirst`); unchanged if it is in none of them. */
function marksAfter(marks: Marks | null, slug: string | undefined, ordered: Fold[]): Marks | null {
  return ordered.reduce((m, fold) => {
    const sets = slug === undefined ? undefined : fold.lifts[slug];
    return sets ? addSession(m, sets) : m;
  }, marks);
}

/**
 * The list of all exercises with finished workouts counted into the marks, as `withFolds` does. One
 * never done before has no last time: only the server's next answer says that.
 */
export function listWithFolds(list: ListedExercise[], folds: Fold[]): ListedExercise[] {
  if (folds.length === 0) return list;
  const ordered = oldestFirst(folds);
  return list.map((exercise) => {
    const before = exercise.done?.marks ?? null;
    const marks = marksAfter(before, exercise.slug, ordered);
    if (marks === null || marks === before) return exercise;
    return { ...exercise, done: { last: null, held: null, ...exercise.done, marks } };
  });
}

/**
 * The prepared workout with finished workouts counted in, oldest first. Marks and totals stay
 * as they are while totals are not known (kept by an older version): only the stacks change.
 */
export function withFolds(prepared: PreparedWorkout, folds: Fold[]): PreparedWorkout {
  if (folds.length === 0) return prepared;
  const ordered = oldestFirst(folds);
  const stacks = ordered
    .reduce((all, fold) => (fold.stack ? withStack(all, fold.stack) : all), prepared.stacks)
    .slice(-STACKS);
  const totals = prepared.totals;
  if (totals === null) return { ...prepared, stacks };

  const planned = plannedSlugs(prepared);
  const items = prepared.items.map((item) => {
    const substituteMarks = { ...item.substitute_marks };
    for (const { slug } of item.substitutes) {
      const marks = marksAfter(substituteMarks[slug] ?? null, slug, ordered);
      if (marks) substituteMarks[slug] = marks;
    }
    return {
      ...item,
      marks: marksAfter(item.marks, planned.get(item.item_id), ordered),
      substitute_marks: substituteMarks,
    };
  });
  const volume = ordered.reduce((sum, fold) => sum + milliKg(fold.volumeKg), 0);
  return {
    ...prepared,
    items,
    stacks,
    totals: {
      workouts: totals.workouts + ordered.filter((fold) => fold.stack !== null).length,
      sets: totals.sets + ordered.reduce((sum, fold) => sum + fold.sets, 0),
      volume_kg: kgOfMilli(milliKg(totals.volume_kg) + volume),
    },
  };
}
