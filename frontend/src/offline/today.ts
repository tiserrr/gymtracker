// What this device keeps for Today: the last answer of /today and of /progress/board, one record
// each in `meta`. Like a prepared workout (see "Folding" in db.ts), each keeps the server's answer
// as it came, and beside it every workout finished on this phone that the answer cannot count.
// Reading puts them together, so a workout is counted once: before it is sent, after it is sent
// while an older answer is still kept (the workout itself is then gone from this device), and
// once a fresh answer has it.
//
// The rules are pure functions in features/today/offlineToday.ts.
import { getQueryClient, ME_KEY, type Me } from "../api/client";
import {
  type Board,
  BOARD_STACKS,
  type BoardFold,
  dayIn,
  type FinishedToday,
  foldIntoBoard,
  offlineToday,
  type Today,
  withFinished,
} from "../features/today/offlineToday";
import { foldOf, sessionReward } from "../features/workout/rewards";
import type { WorkoutState } from "../features/workout/workoutMachine";
import type { Units } from "../lib/units";
import {
  allPrepared,
  answerCounts,
  type FinishedWorkout,
  foldPrepared,
  getMeta,
  preparedIds,
  setMeta,
} from "./db";
import { inTurn, listWorkouts } from "./queue";
import { readKeptToday } from "./upgrade";

const TODAY = "today";
const BOARD = "board";
const TODAY_KEY = ["today"] as const;
export const BOARD_KEY = ["progress", "board"] as const;

/** The workout Today shows. */
export interface Chosen {
  planId: string;
  workoutId: string;
}

/** The `today` record. */
export interface KeptToday {
  /** The user's date when it was asked. */
  date: string;
  today: Today;
  /** When the answer arrived. */
  savedAt: number;
  /** Workouts finished on this device that the answer cannot count, by session id. */
  finished: Record<string, FinishedToday>;
}

/** The `board` record. */
export interface KeptBoard {
  /** The weights in it are in this unit. */
  units: Units;
  board: Board;
  savedAt: number;
  folds: Record<string, BoardFold>;
}

// ---- The user's settings

function userSettings(): { timeZone: string; units: Units } {
  const settings = getQueryClient().getQueryData<Me | null>(ME_KEY)?.settings;
  return { timeZone: settings?.timezone ?? "UTC", units: settings?.units === "lb" ? "lb" : "kg" };
}

/** The user's calendar date, in their time zone (spec: the user's zone decides "today"). */
export function userDate(at = Date.now()): string {
  return dayIn(userSettings().timeZone, at);
}

// ---- Finished workouts

export function finishedWorkout(state: WorkoutState, sent: boolean): FinishedWorkout {
  return {
    planId: state.planId,
    workoutId: state.prepared.session_template.workout.id,
    fold: foldOf(state),
    plates: sessionReward(state, userSettings().units).plates,
    endedAt: state.endedAt ?? state.sessionUpdatedAt,
    sent,
  };
}

/** Every finished workout still on this device. */
export async function finishedWorkouts(): Promise<FinishedWorkout[]> {
  return (await listWorkouts())
    .filter(({ state }) => state.status === "finished")
    .map(({ state, sent }) => finishedWorkout(state, sent));
}

// The Today answer does not say which sessions it counts, so the time decides.
const todayCounts = ({ savedAt }: KeptToday, workout: FinishedWorkout) =>
  workout.sent && workout.endedAt <= savedAt;

const boardCounts = ({ board, savedAt }: KeptBoard, workout: FinishedWorkout) =>
  answerCounts({ stacks: board.stacks, savedAt, limit: BOARD_STACKS }, workout);

const finishedToday = ({ planId, workoutId, fold }: FinishedWorkout): FinishedToday => ({
  sessionId: fold.sessionId,
  planId,
  workoutId,
  startedAt: fold.startedAt,
});

const boardFold = ({ fold, plates }: FinishedWorkout): BoardFold => ({ fold, plates });

// ---- Keeping and reading the answers

/** Keep a fresh answer; returns Today as the phone shows it. */
export function keepToday(date: string, today: Today): Promise<Today> {
  const savedAt = Date.now();
  return inTurn(async () => {
    const record: KeptToday = { date, today, savedAt, finished: {} };
    for (const workout of await finishedWorkouts()) {
      if (!todayCounts(record, workout)) {
        record.finished[workout.fold.sessionId] = finishedToday(workout);
      }
    }
    await setMeta(TODAY, record);
    return shownToday(record, date);
  });
}

const shownToday = (record: KeptToday, date: string) =>
  withFinished(
    offlineToday(record, date),
    Object.values(record.finished),
    date,
    userSettings().timeZone,
  );

/**
 * Today on `date` from the kept answer; null if nothing kept can be shown. On a later day it
 * lists the plan's workouts that are kept on this phone, since only those can start.
 */
export async function keptToday(date: string): Promise<Today | null> {
  const kept = await getMeta<unknown>(TODAY);
  if (!kept) return null;
  const record = readKeptToday(kept);
  const today = shownToday(record, date);
  if (record.date === date || today.plan_id === null) return today;
  const ids = await preparedIds(today.plan_id);
  const week = today.week.filter((w) => ids.includes(w.workout_id));
  return week.length > 0 ? { ...today, week } : null;
}

/** Keep fresh figures; returns them as the phone shows them. */
export function keepBoard(chosen: Chosen | null, board: Board): Promise<Board> {
  const savedAt = Date.now();
  return inTurn(async () => {
    const { units } = userSettings();
    const record: KeptBoard = { units, board, savedAt, folds: {} };
    for (const workout of await finishedWorkouts()) {
      if (!boardCounts(record, workout)) record.folds[workout.fold.sessionId] = boardFold(workout);
    }
    await setMeta(BOARD, record);
    // Nothing to add: exactly as the server said.
    return Object.keys(record.folds).length === 0 ? board : shownBoard(record, chosen);
  });
}

async function shownBoard({ board, folds }: KeptBoard, chosen: Chosen | null): Promise<Board> {
  const prepared = await allPrepared(chosen?.planId ?? null);
  const workoutId = chosen?.workoutId ?? null;
  return foldIntoBoard(board, Object.values(folds), prepared, { ...userSettings(), workoutId });
}

/**
 * The kept figures for the workout shown, whatever workout they were asked for; null without any
 * in the user's unit. The goals always come from the kept prepared workouts, also with nothing
 * to add: Lift starts from those, and they may be older or newer than the figures.
 */
export async function keptBoard(chosen: Chosen | null): Promise<Board | null> {
  const record = await getMeta<KeptBoard>(BOARD);
  return record?.units === userSettings().units ? shownBoard(record, chosen) : null;
}

// ---- When a workout finishes

/** The record with this workout added or replaced, or taken out (`entry` null). */
function changed<T>(entries: Record<string, T>, sessionId: string, entry: T | null) {
  const next = { ...entries };
  if (entry === null) delete next[sessionId];
  else next[sessionId] = entry;
  return next;
}

/**
 * Count one workout in every kept answer that cannot count it yet, in place of its earlier self;
 * `null` takes it out (reopened or deleted). What is on screen follows at once. Runs inside
 * `inTurn`, as every write to these records does.
 */
export async function foldFinished(
  sessionId: string,
  workout: FinishedWorkout | null,
): Promise<void> {
  await foldPrepared(sessionId, workout);
  const kept = await getMeta<unknown>(TODAY);
  if (kept) {
    const record = readKeptToday(kept);
    if (!workout || sessionId in record.finished || !todayCounts(record, workout)) {
      const entry = workout && finishedToday(workout);
      await setMeta(TODAY, { ...record, finished: changed(record.finished, sessionId, entry) });
    }
  }
  const board = await getMeta<KeptBoard>(BOARD);
  if (board && (!workout || sessionId in board.folds || !boardCounts(board, workout))) {
    const entry = workout && boardFold(workout);
    await setMeta(BOARD, { ...board, folds: changed(board.folds, sessionId, entry) });
  }
  await refreshShown();
}

/**
 * Put what the kept answers say now into the query cache, over answers from before: Today would
 * otherwise show the old "to go" until the server answers or the request fails. Both queries are
 * always stale, so they are still asked again when Today opens.
 */
export async function refreshShown(): Promise<void> {
  const client = getQueryClient();
  if (client.getQueryData(TODAY_KEY)) {
    const today = await keptToday(userDate());
    if (today) client.setQueryData(TODAY_KEY, today);
  }
  for (const { queryKey, state } of client.getQueryCache().findAll({ queryKey: BOARD_KEY })) {
    if (state.data === undefined) continue;
    const board = await keptBoard(queryKey[BOARD_KEY.length] as Chosen | null);
    if (board) client.setQueryData(queryKey, board);
  }
}
