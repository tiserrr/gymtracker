// What this device keeps for Today: the last answer of /today and of /progress/board, one record
// each in `meta`. Like a prepared workout (see "Folding" in db.ts), each keeps the server's answer
// as it came, and beside it every workout finished on this phone that the answer cannot count.
// Reading puts them together, so a workout is counted once: before it is sent, after it is sent
// while an older answer is still kept (the workout itself is then gone from this device), and
// once a fresh answer has it.
//
// What an answer counts is read from the answer: the session ids /today names, the stacks of the
// board, and what the server had when it was asked (asks.ts). Never from when it arrived.
//
// The rules are pure functions in features/today/offlineToday.ts.
import { getQueryClient, ME_KEY, type Me } from "../api/client";
import {
  type Board,
  type BoardFold,
  countsIn,
  dayIn,
  type FinishedToday,
  foldIntoBoard,
  offlineToday,
  type Today,
  withFinished,
  withoutGone,
} from "../features/today/offlineToday";
import { foldOf, sessionReward } from "../features/workout/rewards";
import type { WorkoutState } from "../features/workout/workoutMachine";
import type { Units } from "../lib/units";
import { type Ask, isOlder, nowKept } from "./asks";
import { ClearedMeanwhile, clearings } from "./clearings";
import {
  allPrepared,
  carried,
  changeFolds,
  EXERCISES,
  type FinishedWorkout,
  getMeta,
  listed,
  preparedIds,
  rememberedUser,
  setMetaSince,
  stacksWithout,
  staying,
} from "./db";
import { type KeptExercises, keptExerciseList } from "./exerciseList";
import { deletedByUser, onServerAgain } from "./marks";
import { currentSessionId, drop, hear, inTurn, listWorkouts, statesHere } from "./queue";
import { readKeptToday } from "./upgrade";
import type { State } from "./workoutState";

const TODAY = "today";
const BOARD = "board";
const TODAY_KEY = ["today"] as const;
export const BOARD_KEY = ["progress", "board"] as const;
/** Under "prepare": what makes every prepared workout old makes the list of all exercises old. */
export const EXERCISES_KEY = ["prepare", "exercises"] as const;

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
  /** Workouts finished on this device that the answer does not count, by session id. */
  finished: Record<string, FinishedToday>;
}

/** The `board` record. */
export interface KeptBoard {
  /** The weights in it are in this unit. */
  units: Units;
  board: Board;
  /** What each workout finished on this device adds that the answer does not count. */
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

function finishedWorkout(state: WorkoutState): FinishedWorkout {
  return {
    planId: state.planId,
    workoutId: state.prepared.session_template.workout.id,
    fold: foldOf(state),
    plates: sessionReward(state, userSettings().units).plates,
  };
}

/** Every finished workout still on this device. */
export async function finishedWorkouts(): Promise<FinishedWorkout[]> {
  return (await listWorkouts())
    .filter(({ is }) => is === "finished")
    .map(({ state }) => finishedWorkout(state));
}

const finishedToday = ({ planId, workoutId, fold }: FinishedWorkout): FinishedToday => ({
  sessionId: fold.sessionId,
  planId,
  workoutId,
  startedAt: fold.startedAt,
});

const boardFold = ({ fold, plates }: FinishedWorkout): BoardFold => ({ fold, plates });

function byId<T>(workouts: FinishedWorkout[], entry: (w: FinishedWorkout) => T): Record<string, T> {
  return Object.fromEntries(workouts.map((w) => [w.fold.sessionId, entry(w)]));
}

// ---- Keeping and reading the answers

/**
 * The `today` record. One of an older version does not say what it counts, so it is taken to
 * count none of the workouts finished here: the week may say one too many until the next answer,
 * never one too few.
 */
async function keptRecord(): Promise<KeptToday | null> {
  const kept = await getMeta<unknown>(TODAY);
  if (!kept) return null;
  const record = readKeptToday(kept);
  const finished = record.finished ?? byId(await finishedWorkouts(), finishedToday);
  return { ...record, finished };
}

/** Before finished workouts are let go of: have a record of an older version know them. */
export function upgradeToday(): Promise<void> {
  const clearing = clearings();
  return inTurn(async () => {
    const user = (await rememberedUser())?.id;
    const record = await keptRecord();
    if (record) await setMetaSince({ clearing, user }, TODAY, record);
  });
}

/** Keep the answer to `asked`; returns Today as the phone shows it. */
export function keepToday(asked: Ask, date: string, today: Today): Promise<Today> {
  return inTurn(async () => {
    if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
    const older = await keptRecord();
    if (older && isOlder(TODAY, asked)) return shownToday(older, userDate());
    const { active_session_id: active, done_sessions, rotated_from } = today;
    const named = [active, ...done_sessions, rotated_from?.session_id].filter((id) => id != null);
    await onServerAgain(named, asked.deleted);
    // Going on here although the answer has it finished: another device finished it, unless it was
    // reopened here, which the server had not heard when it was asked.
    for (const { state, is } of await listWorkouts()) {
      const id = state.sessionId;
      // Finished on the server when it was asked, and going on in the answer: another device
      // reopened it. Its newest state is there.
      if (is === "finished" && id === active && asked.sent.has(id)) await drop(id);
      if (is === "finished" || is === "reopened" || asked.done.has(id)) continue;
      if (countsIn(today, id)) await hearOf(id, { status: "finished", endedAt: null });
    }
    const before = await keptRecord();
    const record: KeptToday = {
      date,
      today,
      finished: carried(
        before?.finished ?? {},
        byId(await finishedWorkouts(), finishedToday),
        (id) => asked.sent.has(id) || countsIn(today, id),
      ),
    };
    await setMetaSince(asked, TODAY, record);
    nowKept(TODAY, asked);
    return shownToday(record, date);
  });
}

async function shownToday(record: KeptToday, date: string): Promise<Today> {
  // What this phone knows of a workout is newer than the answer, which may still count one that is
  // going on again or was deleted, or offer one to resume that is over.
  const states = await statesHere();
  const inState = (...some: State[]) =>
    [...states].filter(([, state]) => some.includes(state)).map(([id]) => id);
  const active = record.today.active_session_id;
  const over = active !== null && inState("finished", "deleted").includes(active);
  const today = withoutGone(
    { ...record.today, active_session_id: over ? null : active },
    inState("active", "reopened", "deleted"),
  );
  return withFinished(
    offlineToday({ ...record, today }, date),
    staying(record.finished, new Set(inState("deleted"))),
    date,
    userSettings().timeZone,
  );
}

/**
 * Today on `date` from the kept answer; null if nothing kept can be shown. When it can only list
 * the plan's workouts (a later day), those are the ones kept on this phone: only they can start.
 */
export async function keptToday(date: string): Promise<Today | null> {
  const record = await keptRecord();
  if (!record) return null;
  const today = await shownToday(record, date);
  if (today.plan_id === null || today.workouts.length > 0 || today.next) return today;
  if (record.date === date && record.today.week.length === 0) return today; // an empty plan
  const ids = await preparedIds(today.plan_id);
  const week = today.week.filter((w) => ids.includes(w.workout_id));
  return week.length > 0 ? { ...today, week } : null;
}

/** Keep the figures of `asked`; returns them as the phone shows them. */
export function keepBoard(asked: Ask, chosen: Chosen | null, board: Board): Promise<Board> {
  return inTurn(async () => {
    if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
    const { units } = userSettings();
    const before = await getMeta<KeptBoard>(BOARD);
    if (before?.units === units && isOlder(BOARD, asked)) return shownBoard(before, chosen);
    await onServerAgain(board.stacks.map((stack) => stack.session_id), asked.deleted);
    // Plates kept in the other unit are not those of this one.
    const folds = Object.entries(before?.folds ?? {}).map(
      ([id, entry]) => [id, before!.units === units ? entry : { ...entry, plates: [] }] as const,
    );
    const record: KeptBoard = {
      units,
      board,
      folds: carried(
        Object.fromEntries(folds),
        byId(await finishedWorkouts(), boardFold),
        (id, { fold }) => asked.sent.has(id) || listed(board.stacks, fold),
      ),
    };
    await setMetaSince(asked, BOARD, record);
    nowKept(BOARD, asked);
    return shownBoard(record, chosen);
  });
}

async function shownBoard({ board, folds }: KeptBoard, chosen: Chosen | null): Promise<Board> {
  const prepared = await allPrepared(chosen?.planId ?? null);
  const workoutId = chosen?.workoutId ?? null;
  const deleted = await deletedByUser();
  const left = { ...board, stacks: stacksWithout(board.stacks, deleted) };
  return foldIntoBoard(left, staying(folds, deleted), prepared, { ...userSettings(), workoutId });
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

// ---- When a workout finishes, is fixed, is reopened or is deleted
//
// These run inside `inTurn`, as every write to these records does. Each kept answer either counts a
// finished workout or has it beside it, so only finishing adds one; a fix replaces what is there.

function without<T>(entries: Record<string, T>, id: string): Record<string, T> {
  if (!(id in entries)) return entries;
  const next = { ...entries };
  delete next[id];
  return next;
}

/** Change the kept answers, then what is on screen. `owner`: whose workout it is about, if known. */
async function change(changes: {
  owner?: string;
  /** Of each prepared workout, and of the list of all exercises. */
  prepared: Parameters<typeof changeFolds>[1];
  today: (record: KeptToday) => KeptToday;
  board: (record: KeptBoard) => KeptBoard;
}): Promise<void> {
  const since = { clearing: clearings(), user: changes.owner ?? (await rememberedUser())?.id };
  await changeFolds(since.user, changes.prepared);
  const today = await keptRecord();
  if (today) await setMetaSince(since, TODAY, changes.today(today));
  const board = await getMeta<KeptBoard>(BOARD);
  if (board) await setMetaSince(since, BOARD, changes.board(board));
  const list = await getMeta<KeptExercises>(EXERCISES);
  if (list) {
    const folds = changes.prepared(list.folds, list.answer.stacks);
    if (folds !== list.folds) await setMetaSince(since, EXERCISES, { ...list, folds });
  }
  await refresh();
}

/**
 * Count a finished workout once in every kept answer. `event` "finished": in those that do not
 * count it yet. "fixed": only in place of its earlier self; an answer that counts it has it as it
 * was, until the next one.
 */
export async function foldFinished(
  finishedState: WorkoutState,
  event: "finished" | "fixed",
): Promise<void> {
  // The screen may still hold the id from before an `id_conflict`.
  const id = await currentSessionId(finishedState.sessionId);
  const workout = finishedWorkout({ ...finishedState, sessionId: id });
  const put = <T>(entries: Record<string, T>, entry: T, counted: boolean) =>
    id in entries || (event === "finished" && !counted) ? { ...entries, [id]: entry } : entries;
  await change({
    owner: finishedState.owner,
    prepared: (folds, stacks) => put(folds, workout.fold, listed(stacks, workout.fold)),
    today: (record) => ({
      ...record,
      finished: put(record.finished, finishedToday(workout), countsIn(record.today, id)),
    }),
    board: (record) => ({
      ...record,
      folds: put(record.folds, boardFold(workout), listed(record.board.stacks, workout.fold)),
    }),
  });
}

/**
 * Stop counting a workout: reopened (until it finishes again) or deleted. Today leaves it out at
 * once, and so do the other answers if it was beside them. One that a kept board or prepared
 * workout counts itself stays in its plates and totals until the next answer: what they were
 * without it the answer does not say. So do the stacks if it was reopened (`stacksWithout`).
 */
export async function unfold(sessionId: string): Promise<void> {
  const id = await currentSessionId(sessionId);
  await change({
    prepared: (folds) => without(folds, id),
    today: (record) => ({ ...record, finished: without(record.finished, id) }),
    board: (record) => ({ ...record, folds: without(record.folds, id) }),
  });
}

/** Count a workout that just turned out to be finished (`hear`, `refuse` in queue.ts), if any.
 * What is kept of it is right already: a cache that could not be updated stops nothing. */
export async function countEnded(ended: WorkoutState | null): Promise<void> {
  if (ended) await foldFinished(ended, "finished").catch(() => undefined);
}

/** `hear`, and count the workout if this is how it finished. */
export async function hearOf(...heard: Parameters<typeof hear>): Promise<void> {
  await countEnded(await hear(...heard));
}

/** After an `id_conflict`: what was counted under the old id is counted under the new one. */
export function renameFinished(oldId: string, newId: string): Promise<void> {
  const move = <T>(entries: Record<string, T>, renamed: (entry: T) => T) =>
    oldId in entries
      ? { ...without(entries, oldId), [newId]: renamed(entries[oldId]!) }
      : entries;
  const fold = (f: BoardFold["fold"]) => ({
    ...f,
    sessionId: newId,
    stack: f.stack && { ...f.stack, session_id: newId },
  });
  return inTurn(() =>
    change({
      prepared: (folds) => move(folds, fold),
      today: (record) => ({
        ...record,
        finished: move(record.finished, (f) => ({ ...f, sessionId: newId })),
      }),
      board: (record) => ({
        ...record,
        folds: move(record.folds, (f) => ({ ...f, fold: fold(f.fold) })),
      }),
    }),
  );
}

/**
 * Put what the kept answers say now into the query cache, over answers from before: Today would
 * otherwise show the old "to go" until the server answers or the request fails. Both queries are
 * always stale, so they are still asked again when Today opens. The list of all exercises is not:
 * it keeps its age, and stays marked as old if it was.
 */
async function refresh(): Promise<void> {
  const client = getQueryClient();
  const since = clearings();
  const put = (queryKey: readonly unknown[], shown: Today | Board | null) => {
    // Looked at again after the reads: signing out empties the cache.
    const there = client.getQueryState(queryKey)?.data !== undefined;
    if (shown && there && since === clearings()) client.setQueryData(queryKey, shown);
  };
  put(TODAY_KEY, await keptToday(userDate()));
  for (const { queryKey } of client.getQueryCache().findAll({ queryKey: BOARD_KEY })) {
    put(queryKey, await keptBoard(queryKey[BOARD_KEY.length] as Chosen | null));
  }
  if (client.getQueryData(EXERCISES_KEY) === undefined) return;
  const list = await keptExerciseList();
  const was = client.getQueryState(EXERCISES_KEY);
  if (!list || was?.data === undefined || since !== clearings()) return;
  client.setQueryData(EXERCISES_KEY, list, { updatedAt: was.dataUpdatedAt });
  if (was.isInvalidated) {
    void client.invalidateQueries({ queryKey: EXERCISES_KEY, refetchType: "none" });
  }
}

/**
 * What the list of all exercises was worked out from has changed. An answer still on its way is from
 * before: it is dropped, or it would count as new when it comes.
 */
export async function outdateExerciseList(): Promise<void> {
  const client = getQueryClient();
  await client.cancelQueries({ queryKey: EXERCISES_KEY });
  await client.invalidateQueries({ queryKey: EXERCISES_KEY });
}

/** In turn, so that no answer or workout is stored between reading the records and showing them. */
export const refreshShown = () => inTurn(refresh);

/** The date changed while the app was open: show the new day from what is kept, then ask. */
export async function startNewDay(): Promise<void> {
  await refreshShown().catch(() => undefined);
  await getQueryClient().invalidateQueries({ queryKey: TODAY_KEY });
}
