// The offline queue: every workout change is written here first, and `sync.ts` sends what is
// pending. Writing never needs the network, so logging works the same with or without signal.
//
// Sync status per record (see db.ts): `synced` 1 once the server has this exact version. Saving
// a record again with the same stamp (`updatedAt` for a set, `sessionUpdatedAt` for a session)
// keeps it synced, so re-saving everything when a workout opens sends nothing new; a newer stamp
// makes it pending again. The stamps are the reducer's, taken from `Date.now()` at each event,
// and become `client_updated_at` (last write wins on the server).
//
// Renamed ids: after an `id_conflict` the sync gives a record a new id once. The open workout
// screen still holds the old id, so `renamed:<old>` in `meta` points to the new one and every
// save and load goes through it.
import {
  changedSets,
  type LoggedSet,
  settleLoaded,
  type WorkoutState,
} from "../features/workout/workoutMachine";
import type { Me } from "../api/client";
import { ClearedMeanwhile, clearings, deviceCleared, emptyings } from "./clearings";
import { db, type OfflineDB, type SessionRecord, type SetRecord, type StoredWorkout } from "./db";
import { clearMark, type Mark, readMark, WorkoutDeleted, writeMark } from "./marks";
import { changeHeld, countUnsaved } from "./unsaved";
import { readSet, readWorkout } from "./upgrade";

type Listener = () => void;
const listeners = new Set<Listener>();

/** Called after every change to the queue (the sync badge and the poll listen). */
export function onQueueChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  for (const listener of listeners) listener();
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Run a job on this device's storage after the ones asked for before it. Saves go through here,
 * so a quick second tap never lands before the first; so does keeping an answer together with
 * the finished workouts it lacks, so no workout can finish between reading them and keeping it.
 * A job must not wait for `inTurn` itself, nor for the network. One that fails stops no other.
 */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = last.then(job);
  last = run.catch(() => undefined);
  return run;
}

const aliasKey = (id: string) => `renamed:${id}`;

type MetaStore = { get(key: string): Promise<unknown> };

async function currentId(meta: MetaStore, id: string): Promise<string> {
  return ((await meta.get(aliasKey(id))) as string | undefined) ?? id;
}

function keepStatus<T extends SessionRecord | SetRecord>(old: T | undefined, sameVersion: boolean) {
  return {
    synced: old && sameVersion ? old.synced : 0,
    failed: old && sameVersion ? old.failed : null,
    renamed: old?.renamed ?? false,
  } as const;
}

function withoutSets(state: WorkoutState): StoredWorkout {
  const stored: Partial<WorkoutState> = { ...state };
  delete stored.sets;
  return stored as StoredWorkout;
}

/** Whether the server's copy is a finished workout (records of older versions: as last sent). */
const finishedThere = (record: SessionRecord): boolean =>
  record.finishedThere ?? (record.synced === 1 && record.state.status === "finished");

const saving = (database: OfflineDB) =>
  database.transaction(["sessions", "sets", "meta"], "readwrite");
type Saving = ReturnType<typeof saving>;

/** Write the workout's state, without its sets; returns why it had left this device, if it had. */
async function putSession(tx: Saving, state: WorkoutState, reopens: boolean) {
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, state.sessionId);
  const mark = await readMark(meta, id);
  if (mark === "deleted") throw new WorkoutDeleted();
  if (mark) await clearMark(meta, id);
  const lastSetId = state.lastSetId && (await currentId(meta, state.lastSetId));
  const restSetId = state.restSetId && (await currentId(meta, state.restSetId));
  const rewardedSetId = state.rewardedSetId && (await currentId(meta, state.rewardedSetId));
  const stored: StoredWorkout = {
    ...withoutSets(state),
    sessionId: id,
    lastSetId,
    restSetId,
    rewardedSetId,
  };
  const old = await tx.objectStore("sessions").get(id);
  const same = old?.state.sessionUpdatedAt === state.sessionUpdatedAt;
  await tx.objectStore("sessions").put({
    id,
    state: stored,
    ...keepStatus(old, same),
    finishedThere: old ? finishedThere(old) : false,
    reopened: state.status === "active" && (reopens || old?.reopened === true),
  });
  return mark;
}

/** Write one logged set; pending until the server has this version. */
async function putSet(tx: Saving, sessionId: string, set: LoggedSet): Promise<void> {
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, set.id);
  const session = await currentId(meta, sessionId);
  const old = await tx.objectStore("sets").get(id);
  const same = old?.set.updatedAt === set.updatedAt && old.sessionId === session;
  await tx
    .objectStore("sets")
    .put({ id, sessionId: session, set: { ...set, id }, ...keepStatus(old, same) });
}

/** Run `write` in one transaction: all of it is stored, or none and this throws. */
async function save(write: (tx: Saving) => Promise<void>, since = emptyings()): Promise<void> {
  const database = await db();
  if (since !== emptyings()) throw new ClearedMeanwhile();
  const tx = saving(database);
  try {
    await write(tx);
    await tx.done;
  } catch (error) {
    tx.done.catch(() => undefined); // the error itself is thrown below
    try {
      tx.abort();
    } catch {
      // The browser has undone it already.
    }
    throw error;
  }
  changed();
}

/**
 * Save a workout with the sets that changed since `from` (all of them if that is null, or if the
 * phone had let go of it). `reopens`: it was finished here and is active again. Refused if the
 * user deleted it (marks.ts), or if the device was emptied `since` the save was asked for: it may
 * be another person's by now. With `owner`, also if anyone else, or nobody, is signed in on this
 * phone (a save tried again later: another tab may have changed that).
 */
export function saveWorkout(
  from: WorkoutState | null,
  after: WorkoutState,
  reopens: boolean,
  since: number,
  owner?: string,
): Promise<void> {
  return save(async (tx) => {
    // Read in the same transaction: another tab may sign someone else in at any moment.
    const user = owner && ((await tx.objectStore("meta").get("me")) as Me | undefined);
    if (owner && (!user || user.id !== owner)) throw new ClearedMeanwhile();
    const mark = await putSession(tx, after, reopens);
    const all = from === null || mark === "sent";
    for (const set of all ? Object.values(after.sets) : changedSets(from, after)) {
      await putSet(tx, after.sessionId, set);
    }
  }, since);
}

/** The workout's state alone, or one set alone. The app saves both at once (`saveWorkout`); the
 * tests of the queue and the sync put single records in place with these. */
export const saveSession = (state: WorkoutState): Promise<void> =>
  save(async (tx) => void (await putSession(tx, state, false)));
export const saveSet = (sessionId: string, set: LoggedSet): Promise<void> =>
  save((tx) => putSet(tx, sessionId, set));

/**
 * Save a workout that only reads as finished (an older version's "all done", `settleLoaded`) as
 * finished, to be sent. It is read again here: since the caller listed it, the user may have
 * changed or deleted it, and an old copy must not come back.
 */
export async function saveUpgraded(sessionId: string): Promise<void> {
  const tx = (await db()).transaction(["sessions", "sets"], "readwrite");
  const record = await tx.objectStore("sessions").get(sessionId);
  if (!record) return;
  const state = joined(record, await tx.objectStore("sets").index("sessionId").getAll(sessionId));
  if (state.sessionUpdatedAt === record.state.sessionUpdatedAt) return;
  await tx.objectStore("sessions").put({
    id: sessionId,
    state: withoutSets(state),
    ...keepStatus(record, false),
    finishedThere: finishedThere(record),
    reopened: false,
  });
  await tx.done;
  changed();
}

/**
 * Keep a workout just read from the server: it is synced. One already here is left alone. Not if
 * the device was cleared `since` it was asked for (it may be the previous person's), nor if the
 * user deleted the workout meanwhile.
 */
export async function saveFetched(since: number, state: WorkoutState): Promise<void> {
  const database = await db();
  if (since !== clearings()) throw new ClearedMeanwhile();
  const tx = saving(database);
  const { sessionId } = state;
  const mark = await readMark(tx.objectStore("meta"), sessionId);
  if (mark !== "deleted" && !(await tx.objectStore("sessions").get(sessionId))) {
    const status = { synced: 1, failed: null, renamed: false } as const;
    if (mark) await clearMark(tx.objectStore("meta"), sessionId);
    await tx.objectStore("sessions").put({ id: sessionId, state: withoutSets(state), ...status });
    for (const set of Object.values(state.sets)) {
      await tx.objectStore("sets").put({ id: set.id, sessionId, set, ...status });
    }
  }
  await tx.done;
  changed();
}

/** Everything the server does not have yet, oldest first; refused items are left out. */
export async function pending(): Promise<{ sessions: SessionRecord[]; sets: SetRecord[] }> {
  const database = await db();
  const [sessions, sets] = await Promise.all([
    database.getAllFromIndex("sessions", "synced", 0),
    database.getAllFromIndex("sets", "synced", 0),
  ]);
  return {
    sessions: sessions
      .filter((r) => r.failed === null)
      .map((r) => ({ ...r, state: readWorkout(r.state) }))
      .sort((a, b) => (a.state.startedAt ?? 0) - (b.state.startedAt ?? 0)),
    sets: sets
      .filter((r) => r.failed === null)
      .map((r) => ({ ...r, set: readSet(r.set) }))
      .sort((a, b) => a.set.completedAt - b.set.completedAt || a.id.localeCompare(b.id)),
  };
}

/** How many items wait to be sent, and how many the server refused for good. */
export async function counts(): Promise<{ pending: number; failed: number }> {
  const database = await db();
  const unsent = [
    ...(await database.getAllFromIndex("sessions", "synced", 0)),
    ...(await database.getAllFromIndex("sets", "synced", 0)),
  ];
  const failed = unsent.filter((r) => r.failed !== null).length;
  return { pending: unsent.length - failed, failed };
}

/** A kept workout with its sets, read as this version reads them (offline/upgrade.ts). */
function joined(record: SessionRecord, sets: SetRecord[]): WorkoutState {
  const state = readWorkout(record.state);
  return settleLoaded({
    ...state,
    sets: Object.fromEntries(sets.map((r) => [r.id, readSet(r.set)])),
  });
}

/** The workout as this device last saved it, sets included; null if it has none. */
export async function loadSession(sessionId: string): Promise<WorkoutState | null> {
  const database = await db();
  const id = await currentId(database.transaction("meta").store, sessionId);
  const record = await database.get("sessions", id);
  if (!record) return null;
  return joined(record, await database.getAllFromIndex("sets", "sessionId", id));
}

/**
 * Every workout on this device; whether any of it has not reached the server (`unsynced`), and
 * whether its session record has (`sent`: the server knows its status and times), and whether the
 * server's copy is finished (`finishedThere`: also while a later change here waits to be sent).
 *
 * `reopened` is the one rule for a workout still active here that the server calls finished: true
 * if that is its finish from this phone, reopened since, which the server has not heard yet (it
 * goes on here); false if it was finished on another device (it is done, whatever change of it
 * still waits here).
 */
export async function listWorkouts(): Promise<
  { state: WorkoutState; unsynced: boolean; sent: boolean; finishedThere: boolean; reopened: boolean }[]
> {
  const database = await db();
  const sessions = await database.getAll("sessions");
  return Promise.all(
    sessions.map(async (record) => {
      const sets = await database.getAllFromIndex("sets", "sessionId", record.id);
      const state = joined(record, sets);
      // Read as finished although kept active (an older version's "all done"): not sent yet.
      const upgraded = state.sessionUpdatedAt !== record.state.sessionUpdatedAt;
      const sent = !upgraded && record.synced === 1;
      const unsynced = !sent || sets.some((s) => s.synced === 0);
      return {
        state,
        unsynced,
        sent,
        finishedThere: finishedThere(record),
        reopened: state.status === "active" && record.reopened === true,
      };
    }),
  );
}

/** Whether anything of this workout has not reached the server yet. */
export async function hasUnsynced(sessionId: string): Promise<boolean> {
  const database = await db();
  const id = await currentId(database.transaction("meta").store, sessionId);
  const record = await database.get("sessions", id);
  const sets = await database.getAllFromIndex("sets", "sessionId", id);
  return record?.synced === 0 || sets.some((s) => s.synced === 0);
}

/** Whether the server has this session record as it is now (its status and times). */
export async function sessionSent(sessionId: string): Promise<boolean> {
  const database = await db();
  const id = await currentId(database.transaction("meta").store, sessionId);
  return (await database.get("sessions", id))?.synced === 1;
}

/** Whether this device holds the session as finished (under its id now, after a rename). */
export async function isFinished(sessionId: string): Promise<boolean> {
  const database = await db();
  const id = await currentId(database.transaction("meta").store, sessionId);
  return (await database.get("sessions", id))?.state.status === "finished";
}

/** The id a session has now (after an `id_conflict` rename), or the id itself. */
export async function currentSessionId(sessionId: string): Promise<string> {
  return currentId((await db()).transaction("meta").store, sessionId);
}

/**
 * Drop a workout and its sets from this device, and mark why (marks.ts). "sent": not if any of it
 * is unsent. That is read in the transaction that deletes, so nothing can be saved in between; it
 * waits for nothing but its own requests, or it would close early.
 */
async function drop(sessionId: string, why: Mark): Promise<void> {
  const tx = (await db()).transaction(["sessions", "sets", "meta"], "readwrite");
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, sessionId);
  const session = await tx.objectStore("sessions").get(id);
  const sets = await tx.objectStore("sets").index("sessionId").getAll(id);
  if (why === "sent" && (session?.synced === 0 || sets.some((s) => s.synced === 0))) return;
  await tx.objectStore("sessions").delete(id);
  for (const set of sets) await tx.objectStore("sets").delete(set.id);
  // Not here any more: the mark from when it left stands.
  if (session || why === "deleted") await writeMark(meta, id, why);
  // The `renamed:` pointers to a sent workout stay: saved again under an old id, it would be
  // another workout. To a deleted one there is nothing left to point at.
  if (why === "deleted") {
    const gone = new Set<unknown>([id, ...sets.map((s) => s.id)]);
    for await (const cursor of meta.iterate(IDBKeyRange.bound("renamed:", "renamed:\uffff"))) {
      if (!gone.has(cursor.value)) continue;
      if (cursor.value === id) await writeMark(meta, cursor.key.slice("renamed:".length), why);
      await cursor.delete();
    }
  }
  await tx.done;
  changed();
}

/**
 * The user deleted this workout: drop it, whatever of it was not sent. Call it in turn (it does
 * not wait for one itself), together with taking it out of the kept answers.
 */
export const forgetSession = (sessionId: string): Promise<void> => drop(sessionId, "deleted");

/**
 * Tidy a workout away once the server has it, or deleted it. With anything unsent (waiting or
 * refused) it stays, whatever the caller read before: a set may have been logged since. In turn,
 * so that it sees every change asked for before it.
 */
export const forgetIfSent = (sessionId: string): Promise<void> =>
  inTurn(() => drop(sessionId, "sent"));

const PAIN_KEYS = new Set(["pain", "max_pain", "last_max_pain"]);

/**
 * A copy with every pain score (at any depth) set to null, and every suggestion "held because
 * of pain" (`hold_pain`, which reveals pain at or above a threshold) turned into the neutral
 * "held" reason the server also uses, `manual`.
 */
function withoutPain<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutPain) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      if (PAIN_KEYS.has(key)) return [key, null];
      if (key === "reason" && v === "hold_pain") return [key, "manual"];
      return [key, withoutPain(v)];
    }),
  ) as T;
}

/**
 * Health consent withdrawn: no pain score stays on this device (spec §11), neither in logged
 * sets nor in last time's sets inside prepared workouts. Cached prepared workouts are dropped
 * (Today prepares them again); stored workouts keep theirs, with pain removed.
 */
export async function dropAllHealthData(): Promise<void> {
  deviceCleared(); // a prepared workout still on its way may carry pain: it is not kept
  changeHeld(withoutPain);
  const tx = (await db()).transaction(["sets", "sessions", "prepared"], "readwrite");
  for await (const cursor of tx.objectStore("sets")) {
    await cursor.update(withoutPain(cursor.value));
  }
  for await (const cursor of tx.objectStore("sessions")) {
    await cursor.update(withoutPain(cursor.value));
  }
  await tx.objectStore("prepared").clear();
  await tx.done;
  changed();
}

/**
 * What would be lost if this device were cleared now: logged sets not on the server (waiting or
 * refused), and workouts whose latest state (say, finished offline) is still waiting to go or
 * could not even be stored.
 */
export async function unsynced(): Promise<{ sets: number; workouts: number }> {
  const database = await db();
  const sessions = await database.getAllFromIndex("sessions", "synced", 0);
  return {
    sets: await database.countFromIndex("sets", "synced", 0),
    workouts: sessions.filter((s) => s.failed === null).length + countUnsaved(),
  };
}

// ---- Used by sync.ts once the server has answered

// Each of these reads, compares and writes in one transaction, so a save made while the answer
// is being recorded is either before it (and the stamps differ) or after it: never overwritten.

/** The server has this version of the session (a newer save meanwhile stays pending). */
export async function settleSession(id: string, stamp: number, failed: string | null) {
  const tx = (await db()).transaction("sessions", "readwrite");
  const record = await tx.store.get(id);
  if (record && record.state.sessionUpdatedAt === stamp) {
    const there = failed ? finishedThere(record) : record.state.status === "finished";
    const reopened = failed ? record.reopened : false;
    await tx.store.put({
      ...record,
      synced: failed ? 0 : 1,
      failed,
      finishedThere: there,
      reopened,
    });
  }
  await tx.done;
}

/**
 * A set was refused because the server has no such session (deleted there, or never arrived):
 * send the session again, once. False if it was already sent again, or is not on this device.
 */
export async function resendSession(sessionId: string): Promise<boolean> {
  const tx = (await db()).transaction("sessions", "readwrite");
  const record = await tx.store.get(sessionId);
  const again = !!record && !record.resent && record.failed === null;
  if (record && again) {
    await tx.store.put({ ...record, synced: 0, resent: true, finishedThere: false });
  }
  await tx.done;
  return again;
}

/**
 * The server answered for this version of the set: stored (`failed` null), stored without its
 * pain score (`dropPain`), or refused for good (`failed` code).
 */
export async function settleSet(
  id: string,
  sent: { stamp: number; sessionId: string },
  answer: { failed: string | null; dropPain: boolean },
) {
  const tx = (await db()).transaction("sets", "readwrite");
  const record = await tx.store.get(id);
  if (record) {
    const set = answer.dropPain ? { ...record.set, pain: null } : record.set;
    if (record.set.updatedAt === sent.stamp && record.sessionId === sent.sessionId) {
      const synced = answer.failed ? 0 : 1;
      await tx.store.put({ ...record, set, synced, failed: answer.failed });
    } else if (answer.dropPain) {
      // Changed meanwhile: still pending, but a dropped pain score must not come back.
      await tx.store.put({ ...record, set });
    }
  }
  await tx.done;
}

/**
 * `id_conflict`: the id belongs to someone else. Move the set to `newId` and send it again, once;
 * a second conflict marks it failed. Returns whether it was moved.
 */
export async function renameSet(oldId: string, newId: string): Promise<boolean> {
  const tx = (await db()).transaction(["sets", "sessions", "meta"], "readwrite");
  const sets = tx.objectStore("sets");
  const record = await sets.get(oldId);
  if (!record) return false;
  if (record.renamed) {
    await sets.put({ ...record, failed: "id_conflict" });
    await tx.done;
    return false;
  }
  await sets.delete(oldId);
  await sets.put({
    ...record,
    id: newId,
    set: { ...record.set, id: newId },
    synced: 0,
    failed: null,
    renamed: true,
  });
  await tx.objectStore("meta").put(newId, aliasKey(oldId));
  const session = await tx.objectStore("sessions").get(record.sessionId);
  const pointers = ["lastSetId", "restSetId", "rewardedSetId"] as const;
  if (session && pointers.some((pointer) => session.state[pointer] === oldId)) {
    const rename = (id: string | null | undefined) => (id === oldId ? newId : (id ?? null));
    const state = {
      ...session.state,
      lastSetId: rename(session.state.lastSetId),
      restSetId: rename(session.state.restSetId),
      rewardedSetId: rename(session.state.rewardedSetId),
    };
    await tx.objectStore("sessions").put({ ...session, state });
  }
  await tx.done;
  return true;
}

/** As `renameSet`, for a session; its sets move with it and are sent again. */
export async function renameSession(oldId: string, newId: string): Promise<boolean> {
  const tx = (await db()).transaction(["sessions", "sets", "meta"], "readwrite");
  const sessions = tx.objectStore("sessions");
  const record = await sessions.get(oldId);
  if (!record) return false;
  if (record.renamed) {
    await sessions.put({ ...record, failed: "id_conflict" });
    await tx.done;
    return false;
  }
  await sessions.delete(oldId);
  await sessions.put({
    ...record,
    id: newId,
    state: { ...record.state, sessionId: newId },
    synced: 0,
    failed: null,
    renamed: true,
    finishedThere: false,
  });
  const sets = tx.objectStore("sets");
  for (const set of await sets.index("sessionId").getAll(oldId)) {
    // Refused only because the session was unknown: with the session moved, they can go.
    const failed = set.failed === "unknown_session" ? null : set.failed;
    await sets.put({ ...set, sessionId: newId, synced: 0, failed });
  }
  await tx.objectStore("meta").put(newId, aliasKey(oldId));
  await tx.done;
  return true;
}

/** Tell listeners the queue changed after a batch of `settle*`/`rename*` calls. */
export const queueChanged = changed;
