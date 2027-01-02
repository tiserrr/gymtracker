// This device's storage for training without signal (spec §9.3), in IndexedDB via `idb`.
//
//   prepared  key `${planId}:${workoutId}`: a prepared workout, so one can start offline, and
//             the finished workouts its answer cannot count yet (see "Folding" below)
//   sessions  by id: a workout's state (reducer state without its sets) plus its sync status
//   sets      by id: each logged set plus its sync status; indexes `synced` and `sessionId`. One
//             fixed after its workout left this device is here alone until it is sent
//   meta      key-value: the signed-in user (no tokens); renamed ids; why a workout left this
//             device (`left:<id>`, offline/marks.ts; one being deleted is kept in there until the
//             server confirms); the last answers of Today and its board, with the finished workouts
//             they cannot count (offline/today.ts), and that of the list of all exercises
//             (offline/exerciseList.ts); and that older records were given their owner
//             (`OWNERS_GIVEN`, offline/upgrade.ts)
//
// `synced` is 0 or 1 rather than a boolean because IndexedDB cannot index booleans. An item the
// server refused for good keeps `synced: 0` and gets a `failed` code; it is not sent again.
//
// Pain scores live here (in the sets), so everything is cleared when the user signs out, leaves
// the demo or deletes the account, and pain is removed when health consent is withdrawn. The one
// thing of a person kept outside it, the month card they closed (monthSeen.ts), goes with it.
import { type DBSchema, type IDBPDatabase, openDB } from "idb";

import type { Me } from "../api/client";
import { forgetMonthSeen } from "../features/progress/monthSeen";
import { type Fold, type Plate, type Stack, withFolds } from "../features/workout/rewards";
import type {
  LoggedSet,
  PreparedWorkout,
  WorkoutState,
} from "../features/workout/workoutMachine";
import { type Ask, isOlder, nowKept } from "./asks";
import { ClearedMeanwhile, clearings, deviceEmptied } from "./clearings";
import { deletedByUser } from "./marks";
import { onlyIfOf, userIn } from "./owner";
import { clearAllUnsaved, keepUnsavedOf } from "./unsaved";
import { giveOwners, OWNERS_GIVEN, readPrepared } from "./upgrade";
import type { Status } from "./workoutState";

/** A workout's state as stored: its sets live in their own store. */
export type StoredWorkout = Omit<WorkoutState, "sets">;

interface SyncFields {
  synced: 0 | 1;
  /** Why the server refused it for good (e.g. "id_conflict"); null while it can be sent. */
  failed: string | null;
  /** Given a new id once already after an `id_conflict`. */
  renamed: boolean;
}

export interface SessionRecord extends SyncFields {
  id: string;
  state: StoredWorkout;
  /** Sent again once already because the server had lost it (`unknown_session`). */
  resent?: boolean;
  /** What the server last said it has, whatever changed here since (absent: see `serverCopy` in
   * queue.ts). */
  server?: ServerCopy;
  /** It was finished on this phone and reopened, which the server has not heard yet, or ("sent")
   * has not answered. Absent in records of older versions, which did not note it. */
  reopened?: boolean | "sent";
}

/** The server's copy of a workout; "none": it has none (any more). */
export interface ServerCopy {
  status: Status | "none";
  endedAt: number | null;
}

export interface SetRecord extends SyncFields {
  id: string;
  sessionId: string;
  set: LoggedSet;
  /** Whose it is, for a set fixed while its workout is not on this phone (`saveAlone` in queue.ts).
   * Absent: it goes by its workout. */
  owner?: string;
}

export interface PreparedRecord {
  key: string;
  /** The server's answer as it came. */
  prepared: PreparedWorkout;
  /** When the answer was asked for (older versions: when it arrived); orders the copies. */
  savedAt: number;
  /** Finished workouts on this device the answer cannot count, by session id. */
  folds?: Record<string, Fold>;
}

interface OfflineSchema extends DBSchema {
  prepared: { key: string; value: PreparedRecord };
  sessions: { key: string; value: SessionRecord; indexes: { synced: number } };
  sets: { key: string; value: SetRecord; indexes: { synced: number; sessionId: string } };
  meta: { key: string; value: unknown };
}

export type OfflineDB = IDBPDatabase<OfflineSchema>;

const DB_NAME = "gymtracker";
const DB_VERSION = 1;

let opening: Promise<OfflineDB> | null = null;

export function db(): Promise<OfflineDB> {
  opening ??= openUpgraded();
  return opening;
}

async function openUpgraded(): Promise<OfflineDB> {
  const database = await openDB<OfflineSchema>(DB_NAME, DB_VERSION, {
    upgrade(database) {
      database.createObjectStore("prepared", { keyPath: "key" });
      database.createObjectStore("sessions", { keyPath: "id" }).createIndex("synced", "synced");
      const sets = database.createObjectStore("sets", { keyPath: "id" });
      sets.createIndex("synced", "synced");
      sets.createIndex("sessionId", "sessionId");
      database.createObjectStore("meta");
    },
  });
  // Failed (storage full): what has no owner is not shown until the next start tries again.
  await giveOwners(database).catch(() => undefined);
  return database;
}

/** In `meta`: the list of all exercises (offline/exerciseList.ts). */
export const EXERCISES = "exercises";

export const preparedKey = (planId: string, workoutId: string) => `${planId}:${workoutId}`;

// ---- Folding (spec §4.4: worked out on the phone first, also offline)
//
// A prepared workout carries the marks, totals and stacks as the server knew them. A workout
// finished on this phone is folded in, so the next workout without signal starts from it. Each
// record keeps the server's answer and, by session id, what each finished workout adds (`Fold`);
// reading applies them, so a workout is counted once however often it is folded, and a fixed
// one replaces its own fold. A fresh answer replaces everything, and each finished workout it
// cannot count yet is folded in again.

/** A finished workout on this device, as folding needs it. */
export interface FinishedWorkout {
  planId: string | null;
  workoutId: string;
  fold: Fold;
  /** What it won, as Finish shows it (for the board). */
  plates: Plate[];
}

/**
 * Whether an answer counts this workout, by what the answer itself shows: its stacks list the
 * newest workouts it counts. A workout without a working set adds nothing either way. (One older
 * than all it lists may be counted unseen: see `Ask.sent` for that.)
 */
export function listed(stacks: Stack[], { stack, sessionId }: Fold): boolean {
  return stack === null || stacks.some((s) => s.session_id === sessionId);
}

/**
 * The folds of a new answer, from the workouts finished on this phone and the folds of the answer
 * before it (a workout is let go of once sent, while an older answer can still arrive). `counts`
 * says which ones the new answer has.
 */
export function carried<T>(
  before: Record<string, T>,
  here: Record<string, T>,
  counts: (id: string, entry: T) => boolean,
): Record<string, T> {
  const all = Object.entries({ ...before, ...here });
  return Object.fromEntries(all.filter(([id, entry]) => !counts(id, entry)));
}

/** The folds of the workouts the user did not delete (`leaving`: `deletedByUser`). */
export function staying<T>(folds: Record<string, T>, leaving: ReadonlySet<string>): T[] {
  return Object.entries(folds)
    .filter(([id]) => !leaving.has(id))
    .map(([, fold]) => fold);
}

/**
 * A deleted workout leaves the stacks at once, also when the answer counts it. Not the marks,
 * totals and plates: what they are without it only the next answer can say.
 */
export const stacksWithout = (stacks: Stack[], leaving: ReadonlySet<string>): Stack[] =>
  stacks.filter((stack) => !leaving.has(stack.session_id));

function folded(record: Pick<PreparedRecord, "prepared" | "folds">, leaving: ReadonlySet<string>): PreparedWorkout {
  const prepared = readPrepared(record.prepared);
  const stacks = stacksWithout(prepared.stacks, leaving);
  return withFolds({ ...prepared, stacks }, staying(record.folds ?? {}, leaving));
}

/**
 * Keep a fresh answer with the finished workouts it does not count folded in; returns the
 * prepared workout as the phone uses it. `asked` is what was known when it was asked for. An
 * answer older than the one kept is not kept.
 */
export async function cachePrepared(
  planId: string,
  workoutId: string,
  prepared: PreparedWorkout,
  asked: Ask,
  finished: FinishedWorkout[] = [],
): Promise<PreparedWorkout> {
  const key = preparedKey(planId, workoutId);
  const database = await db();
  const before = await database.get("prepared", key);
  if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
  if (before && isOlder(key, asked)) return folded(before, await deletedByUser());
  const { stacks } = readPrepared(prepared);
  const record: PreparedRecord = {
    key,
    prepared,
    savedAt: asked.at,
    folds: carried(
      before?.folds ?? {},
      Object.fromEntries(finished.map(({ fold }) => [fold.sessionId, fold])),
      (id, fold) => asked.sent.has(id) || listed(stacks, fold),
    ),
  };
  nowKept(key, asked);
  // No await since the check: a clearing from here on comes after this write.
  const tx = database.transaction(["prepared", "meta"], "readwrite");
  await onlyIfOf(asked.user, tx.objectStore("meta"));
  await tx.objectStore("prepared").put(record);
  await tx.done;
  return folded(record, await deletedByUser());
}

/**
 * A prepared workout to go on with one begun on another device, with the finished workouts it does
 * not count folded in, like `cachePrepared`. It is not kept: the copies kept are of the plan as it
 * is now. `then` were finished on this phone when it was asked for, `now` when the answer came.
 */
export async function countIn(
  prepared: PreparedWorkout,
  asked: Ask,
  then: FinishedWorkout[],
  now: FinishedWorkout[],
): Promise<PreparedWorkout> {
  if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
  const { stacks } = readPrepared(prepared);
  const byId = (workouts: FinishedWorkout[]) =>
    Object.fromEntries(workouts.map(({ fold }) => [fold.sessionId, fold]));
  const folds = carried(
    byId(then),
    byId(now),
    (id, fold) => asked.sent.has(id) || listed(stacks, fold),
  );
  return folded({ prepared, folds }, await deletedByUser());
}

/** The workouts folded into any kept prepared workout, by session id. */
export async function foldedIds(): Promise<string[]> {
  const records = await (await db()).getAll("prepared");
  return records.flatMap((record) => Object.keys(record.folds ?? {}));
}

export async function cachedPrepared(
  planId: string,
  workoutId: string,
): Promise<PreparedWorkout | null> {
  const record = await (await db()).get("prepared", preparedKey(planId, workoutId));
  return record ? folded(record, await deletedByUser()) : null;
}

/** Every kept prepared workout (of one plan, if given), the oldest answer first. */
export async function allPrepared(planId: string | null): Promise<PreparedWorkout[]> {
  const records = await (await db()).getAll("prepared");
  const leaving = await deletedByUser();
  return records
    .filter((r) => planId === null || r.key.startsWith(preparedKey(planId, "")))
    .sort((a, b) => a.savedAt - b.savedAt)
    .map((record) => folded(record, leaving));
}

/** The workouts of a plan that can start without signal. */
export async function preparedIds(planId: string): Promise<string[]> {
  const prefix = preparedKey(planId, "");
  const keys = await (await db()).getAllKeys("prepared");
  return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}

/** Drop the prepared workouts that are not among these of the plan: it is followed no longer, or
 * the workout was taken out of it. */
export async function keepOnlyPrepared(planId: string, workoutIds: string[]): Promise<void> {
  const keep = new Set(workoutIds.map((id) => preparedKey(planId, id)));
  const tx = (await db()).transaction("prepared", "readwrite");
  for (const key of await tx.store.getAllKeys()) if (!keep.has(key)) await tx.store.delete(key);
  await tx.done;
}

/** Change the folds of every kept prepared workout of `user`'s; `change` returns the same object
 * for none. */
export async function changeFolds(
  user: string | undefined,
  change: (folds: Record<string, Fold>, stacks: Stack[]) => Record<string, Fold>,
): Promise<void> {
  const tx = (await db()).transaction(["prepared", "meta"], "readwrite");
  await onlyIfOf(user, tx.objectStore("meta"));
  for await (const cursor of tx.objectStore("prepared")) {
    const record = cursor.value;
    const folds = record.folds ?? {};
    const changed = change(folds, readPrepared(record.prepared).stacks);
    if (changed !== folds) await cursor.update({ ...record, folds: changed });
  }
  await tx.done;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("meta", key)) as T | undefined;
}

/** Write a value that was read or asked for before a wait: not if the device was cleared since, or
 * someone else is signed in. */
export async function setMetaSince(
  { clearing, user }: Pick<Ask, "clearing" | "user">,
  key: string,
  value: unknown,
): Promise<void> {
  const tx = (await db()).transaction("meta", "readwrite");
  if (clearing !== clearings()) throw new ClearedMeanwhile();
  await onlyIfOf(user, tx.store);
  await tx.store.put(value, key);
  await tx.done;
}

const everything = (database: OfflineDB) =>
  database.transaction(["prepared", "sessions", "sets", "meta"], "readwrite");

/**
 * Remember who is signed in, so the app opens without signal. Kept without the CSRF token: no
 * token is stored on the device, and a fresh one is fetched before anything is sent.
 * If someone else signed in on this device, the previous user's offline data goes first. Answers
 * kept with nobody remembered have no known owner and go too. Workouts without a known owner stay,
 * and stay nobody's.
 *
 * `asked`: for an answer that was waited for, who the phone remembered then. If it remembers
 * another by now, or nobody, and the answer names neither, it is about the person before, and is
 * refused.
 */
export async function rememberUser(me: Me, asked?: Pick<Ask, "user">): Promise<void> {
  const tx = everything(await db());
  tx.done.catch(() => undefined); // what failed is thrown below
  const meta = tx.objectStore("meta");
  const previous = await userIn(meta);
  if (previous !== me.id) {
    if (asked && asked.user !== previous) throw new ClearedMeanwhile();
    await empty(tx, "owned");
    await meta.put(true, OWNERS_GIVEN); // also if the update could not: they are not this user's
  }
  await meta.put({ ...me, csrf_token: "" }, "me");
  await tx.done;
  if (previous !== me.id) forgetMonthSeen();
  keepUnsavedOf(me.id);
}

/** Who was signed in when the app last reached the server (without the CSRF token). */
export const rememberedUser = () => getMeta<Me>("me");

/** Take everything out of the stores; "owned": but for the workouts whose owner is not known. It
 * only deletes, so that it works with the storage full. */
async function empty(tx: ReturnType<typeof everything>, what: "all" | "owned"): Promise<void> {
  await tx.objectStore("prepared").clear();
  const nobodys = new Set<string>();
  for await (const cursor of tx.objectStore("sessions")) {
    if (what === "owned" && !cursor.value.state.owner) nobodys.add(cursor.key);
    else await cursor.delete();
  }
  for await (const cursor of tx.objectStore("sets")) {
    if (cursor.value.owner || !nobodys.has(cursor.value.sessionId)) await cursor.delete();
  }
  for await (const cursor of tx.objectStore("meta")) {
    if (cursor.key !== OWNERS_GIVEN) await cursor.delete();
  }
}

/** Forget every workout, set and cached answer on this device (sign-out, demo, deletion). */
export async function clearOfflineData(): Promise<void> {
  deviceEmptied(); // first: an answer, a save or a fold still under way is not written behind this
  clearAllUnsaved();
  forgetMonthSeen();
  const tx = everything(await db());
  await empty(tx, "all");
  await tx.done;
}
