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
  counts,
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
  type FinishedWorkout,
  getMeta,
  listed,
  preparedIds,
  rememberedUser,
  setMetaSince,
  staying,
} from "./db";
import { beingDeleted, deletedByUser, onServerAgain } from "./marks";
import { currentSessionId, inTurn, listWorkouts } from "./queue";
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
  /** Workouts finished on this device that the answer does not count, by session id. */
  finished: Record<string, FinishedToday>;
  /** Sessions the answer may count that no longer do, since they were reopened or deleted here. */
  gone: Record<string, Gone>;
}

type Gone = "reopened" | "deleted";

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
    .filter(({ state }) => state.status === "finished")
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
 * The `today` record. One of the previous version does not say what it counts, so it is taken to
 * count none of the workouts finished here: the week may say one too many until the next answer,
 * never one too few.
 */
async function readToday(): Promise<KeptToday | null> {
  const kept = await getMeta<unknown>(TODAY);
  if (!kept) return null;
  const record = readKeptToday(kept);
  const finished = record.finished ?? byId(await finishedWorkouts(), finishedToday);
  return { ...record, finished };
}

/** Before finished workouts are let go of: have a record of the previous version know them. */
export function upgradeToday(): Promise<void> {
  const clearing = clearings();
  return inTurn(async () => {
    const user = (await rememberedUser())?.id;
    const record = await readToday();
    if (record) await setMetaSince({ clearing, user }, TODAY, record);
  });
}

/** Keep the answer to `asked`; returns Today as the phone shows it. */
export function keepToday(asked: Ask, date: string, today: Today): Promise<Today> {
  return inTurn(async () => {
    if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
    const before = await readToday();
    if (before && isOlder(TODAY, asked)) return shownToday(before, userDate());
    const { active_session_id: active, done_sessions, rotated_from } = today;
    const named = [active, ...done_sessions, rotated_from?.session_id].filter((id) => id != null);
    await onServerAgain(named, asked.deleted);
    // Going on here although the answer has it finished: reopened here, which the server had not
    // heard when it was asked. Any other was finished on another device, and is done. (Those the
    // user deleted are left out by their marks, see `shownToday`.)
    const reopened = (await listWorkouts())
      .filter((w) => w.state.status === "active")
      .filter((w) => w.reopened || asked.reopened.has(w.state.sessionId))
      .map(({ state }) => state.sessionId);
    const record: KeptToday = {
      date,
      today,
      finished: carried(
        before?.finished ?? {},
        byId(await finishedWorkouts(), finishedToday),
        (id) => asked.sent.has(id) || counts(today, id),
      ),
      gone: Object.fromEntries(
        reopened.filter((id) => counts(today, id)).map((id) => [id, "reopened" as const]),
      ),
    };
    await setMetaSince(asked, TODAY, record);
    nowKept(TODAY, asked);
    return shownToday(record, date);
  });
}

async function shownToday(record: KeptToday, date: string): Promise<Today> {
  // The answer may still have those the user deleted, also as the workout going on; confirmed or
  // not, until an answer shows that another device created one again (marks.ts).
  const leaving = await deletedByUser();
  const active = record.today.active_session_id;
  const today = withoutGone(
    { ...record.today, active_session_id: active !== null && leaving.has(active) ? null : active },
    [...new Set([...Object.keys(record.gone), ...leaving])],
  );
  return withFinished(
    offlineToday({ ...record, today }, date),
    staying(record.finished, leaving),
    date,
    userSettings().timeZone,
  );
}

/**
 * Today on `date` from the kept answer; null if nothing kept can be shown. When it can only list
 * the plan's workouts (a later day), those are the ones kept on this phone: only they can start.
 */
export async function keptToday(date: string): Promise<Today | null> {
  const record = await readToday();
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
  const counted = staying(folds, await beingDeleted());
  return foldIntoBoard(board, counted, prepared, { ...userSettings(), workoutId });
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
  prepared: Parameters<typeof changeFolds>[1];
  today: (record: KeptToday) => KeptToday;
  board: (record: KeptBoard) => KeptBoard;
}): Promise<void> {
  const since = { clearing: clearings(), user: changes.owner ?? (await rememberedUser())?.id };
  await changeFolds(since.user, changes.prepared);
  const today = await readToday();
  if (today) await setMetaSince(since, TODAY, changes.today(today));
  const board = await getMeta<KeptBoard>(BOARD);
  if (board) await setMetaSince(since, BOARD, changes.board(board));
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
      finished: put(record.finished, finishedToday(workout), counts(record.today, id)),
      gone: without(record.gone, id),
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
 * workout counts itself stays in its stacks, plates and totals until the next answer, also when it
 * is the newest listed: what they were without it the answer does not say.
 */
export async function unfold(sessionId: string, why: Gone): Promise<void> {
  const id = await currentSessionId(sessionId);
  await change({
    prepared: (folds) => without(folds, id),
    today: (record) => ({
      ...record,
      finished: without(record.finished, id),
      gone: { ...record.gone, [id]: why },
    }),
    board: (record) => ({ ...record, folds: without(record.folds, id) }),
  });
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
 * always stale, so they are still asked again when Today opens.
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
}

/** In turn, so that no answer or workout is stored between reading the records and showing them. */
export const refreshShown = () => inTurn(refresh);

/** The date changed while the app was open: show the new day from what is kept, then ask. */
export async function startNewDay(): Promise<void> {
  await refreshShown().catch(() => undefined);
  await getQueryClient().invalidateQueries({ queryKey: TODAY_KEY });
}
