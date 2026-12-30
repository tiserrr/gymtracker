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
  endedElsewhere,
  type LoggedSet,
  settleLoaded,
  stamp,
  type WorkoutState,
} from "../features/workout/workoutMachine";
import type { Me } from "../api/client";
import { ClearedMeanwhile, clearings, deviceCleared } from "./clearings";
import {
  db,
  EXERCISES,
  type OfflineDB,
  rememberedUser,
  type ServerCopy,
  type SessionRecord,
  type SetRecord,
  type StoredWorkout,
} from "./db";
import {
  ALL_MARKS,
  byUser,
  clearMark,
  countDeletes,
  deletedByUser,
  isDeleting,
  readMark,
  WorkoutDeleted,
  writeMark,
} from "./marks";
import { belongsTo, type MetaStore, onlyIfOf, userIn } from "./owner";
import { changeHeld, heldFor } from "./unsaved";
import { readSet, readWorkout } from "./upgrade";
import { type Known, type State, stateOf } from "./workoutState";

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

/** The fields of a workout's state that hold the id of a set. */
const SET_POINTERS = ["lastSetId", "restSetId", "rewardedSetId"] as const;

function withoutSets(state: WorkoutState): StoredWorkout {
  const stored: Partial<WorkoutState> = { ...state };
  delete stored.sets;
  return stored as StoredWorkout;
}

/** What the server last said it has. Not noted (older versions, a workout read from the server):
 * what was sent last, if it was. */
function serverCopy({ server, synced, state }: SessionRecord): ServerCopy | undefined {
  if (server) return server;
  return synced === 1 ? { status: state.status, endedAt: state.endedAt } : undefined;
}

const saving = (database: OfflineDB) =>
  database.transaction(["sessions", "sets", "meta"], "readwrite");
type Saving = ReturnType<typeof saving>;

/** Those of who is signed in (owner.ts). Read before that is asked: never the next person's. */
async function theirs(records: SessionRecord[]): Promise<SessionRecord[]> {
  const user = (await rememberedUser())?.id;
  return records.filter((record) => belongsTo(record.state.owner, user));
}

/** What the server does not have of who is signed in, refused or not. A set goes by its workout, or
 * by its own owner if it is here without one (`saveAlone`). */
async function unsent(): Promise<{ sessions: SessionRecord[]; sets: SetRecord[] }> {
  const database = await db();
  // The sets first: the workout of each is then there to be found.
  const sets = await database.getAllFromIndex("sets", "synced", 0);
  const sessions = await theirs(await database.getAll("sessions"));
  const user = (await rememberedUser())?.id;
  const ids = new Set(sessions.map(({ id }) => id));
  return {
    sessions: sessions.filter((r) => r.synced === 0),
    sets: sets.filter((r) => ids.has(r.sessionId) || belongsTo(r.owner, user)),
  };
}

/**
 * Write the workout's state, without its sets; returns why it had left this device, if it had.
 * `ended`: the finished workout this is a change of. Let go of here, the server has that.
 */
async function putSession(
  tx: Saving,
  state: WorkoutState,
  reopens: boolean,
  ended: WorkoutState | null = null,
) {
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, state.sessionId);
  const mark = await readMark(meta, id);
  if (byUser(mark)) throw new WorkoutDeleted();
  if (mark) await clearMark(meta, id);
  const stored: StoredWorkout = { ...withoutSets(state), sessionId: id };
  for (const pointer of SET_POINTERS) {
    const setId = stored[pointer];
    if (setId) stored[pointer] = await currentId(meta, setId);
  }
  const old = await tx.objectStore("sessions").get(id);
  const same = old?.state.sessionUpdatedAt === state.sessionUpdatedAt;
  // Finished only because another device did that (`joined`): what is kept stays, or an end time
  // guessed here would be sent over the server's.
  const heard = same && old?.state.status === "active" && state.status === "finished";
  // Only a record of an older version that the server does not have yet cannot say.
  const reopened = old?.synced === 0 ? old.reopened : (old?.reopened ?? false);
  let server = old && serverCopy(old);
  if (!old && mark && ended) server = { status: "finished", endedAt: ended.endedAt };
  // Finished again before the server answered to a reopening: whether it had that is not known.
  if (old?.reopened === "sent" && state.status === "finished") server = undefined;
  await tx.objectStore("sessions").put({
    id,
    state: heard ? old.state : stored,
    ...keepStatus(old, same),
    server,
    reopened: state.status === "active" && (reopens || reopened),
  });
  return mark;
}

/**
 * What stays of a set kept here when its workout is saved with `set`: this very version, or one
 * fixed here while the workout was not (`saveAlone`) that is newer than what the workout comes back
 * with. That one does not know its step, so it takes the workout's. Null: `set` is written.
 */
function keptSet(old: SetRecord | undefined, session: string, set: LoggedSet): SetRecord | null {
  if (!old || old.sessionId !== session) return null;
  if (old.owner && old.set.updatedAt >= set.updatedAt) {
    return { ...old, set: { ...old.set, stepKey: set.stepKey } };
  }
  return old.set.updatedAt === set.updatedAt ? old : null;
}

/**
 * Write one logged set; pending until the server has this version. The same version is left as it
 * is: a sync may have taken its pain score out, which the screen still has.
 */
async function putSet(
  tx: Saving,
  sessionId: string,
  set: LoggedSet,
): Promise<void> {
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, set.id);
  const session = await currentId(meta, sessionId);
  const old = await tx.objectStore("sets").get(id);
  const record = { id, sessionId: session, set: { ...set, id }, ...keepStatus(old, false) };
  await tx.objectStore("sets").put(keptSet(old, session, set) ?? record);
}

/** Run `write` in one transaction: all of it is stored, or none and this throws. */
async function save(write: (tx: Saving) => Promise<void>): Promise<void> {
  const tx = saving(await db());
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
 * user deleted it (marks.ts), or if it is not of who is signed in on this phone (owner.ts).
 */
export function saveWorkout(
  from: WorkoutState | null,
  after: WorkoutState,
  reopens: boolean,
): Promise<void> {
  return save(async (tx) => {
    await onlyIfOf(after.owner, tx.objectStore("meta"));
    const mark = await putSession(tx, after, reopens, from?.status === "finished" ? from : null);
    const all = from === null || mark === "sent";
    for (const set of all ? Object.values(after.sets) : changedSets(from, after)) {
      await putSet(tx, after.sessionId, set);
    }
  });
}

/**
 * Change one set of a past workout that is not on this phone: the set is kept alone, with its owner,
 * until the server has it. It makes no workout appear here: everything that lists workouts reads
 * `sessions`. `set` is the set as its sheet shows it; a newer version kept here is changed instead.
 * Returns the set as stored, or null if the workout is on this phone after all, which is then the
 * one place to change it. Refused as `saveWorkout` is.
 */
export async function saveAlone(
  workout: { id: string; owner: string | undefined },
  set: LoggedSet,
  edit: Partial<LoggedSet>,
): Promise<LoggedSet | null> {
  let stored: LoggedSet | null = null;
  await save(async (tx) => {
    const meta = tx.objectStore("meta");
    const { owner } = workout;
    await onlyIfOf(owner, meta);
    const sessionId = await currentId(meta, workout.id);
    if (byUser(await readMark(meta, sessionId))) throw new WorkoutDeleted();
    const session = await tx.objectStore("sessions").get(sessionId);
    if (session && belongsTo(session.state.owner, owner)) return;
    const id = await currentId(meta, set.id);
    const old = await tx.objectStore("sets").get(id);
    const from = old && old.set.updatedAt > set.updatedAt ? readSet(old.set) : set;
    // The sheet may be from before health consent was withdrawn.
    const consent = ((await meta.get("me")) as Me).health_consent;
    const updatedAt = stamp(from.updatedAt, Date.now());
    stored = { ...from, ...edit, id, stepKey: null, pain: consent ? from.pain : null, updatedAt };
    const record = { id, sessionId, owner, set: stored, ...keepStatus(old, false) };
    await tx.objectStore("sets").put(record);
  });
  return stored;
}

/** The workout's state alone, or one set alone, of who is signed in. The app saves both at once
 * (`saveWorkout`); the tests of the queue and the sync put single records in place with these. */
export const saveSession = (state: WorkoutState): Promise<void> =>
  save(async (tx) => {
    const owner = await userIn(tx.objectStore("meta"));
    await putSession(tx, { ...state, owner }, false);
  });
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
  const sets = await tx.objectStore("sets").index("sessionId").getAll(sessionId);
  const { state } = joined(record, sets);
  if (state.sessionUpdatedAt === record.state.sessionUpdatedAt) return;
  await tx.objectStore("sessions").put({
    id: sessionId,
    state: withoutSets(state),
    ...keepStatus(record, false),
    reopened: false,
  });
  await tx.done;
  changed();
}

/**
 * Keep a workout just read from the server: it is synced. One already here is left alone. Not if
 * the device was cleared `since` it was asked for (it may carry pain withdrawn since) or it is not
 * of who is signed in, nor if the user deleted the workout meanwhile. A set fixed here without the
 * workout still waits to be sent.
 */
export async function saveFetched(since: number, state: WorkoutState): Promise<void> {
  const database = await db();
  if (since !== clearings()) throw new ClearedMeanwhile();
  const tx = saving(database);
  const { sessionId } = state;
  await onlyIfOf(state.owner, tx.objectStore("meta"));
  const mark = await readMark(tx.objectStore("meta"), sessionId);
  if (!byUser(mark) && !(await tx.objectStore("sessions").get(sessionId))) {
    const status = { synced: 1, failed: null, renamed: false } as const;
    if (mark) await clearMark(tx.objectStore("meta"), sessionId);
    await tx.objectStore("sessions").put({ id: sessionId, state: withoutSets(state), ...status });
    for (const set of Object.values(state.sets)) {
      const old = await tx.objectStore("sets").get(set.id);
      const record = { id: set.id, sessionId, set, ...status };
      await tx.objectStore("sets").put(keptSet(old, sessionId, set) ?? record);
    }
  }
  await tx.done;
  changed();
}

/** The sets of this workout that wait here, or were refused, of who is signed in. */
export async function setsAlone(sessionId: string): Promise<LoggedSet[]> {
  const { sets } = await unsent();
  return sets.filter((r) => r.sessionId === sessionId).map((r) => readSet(r.set));
}

/** Everything the server does not have yet, oldest first; refused items are left out. */
export async function pending(): Promise<{ sessions: SessionRecord[]; sets: SetRecord[] }> {
  const { sessions, sets } = await unsent();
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

/** How many items wait to be sent (deletes too), and how many the server refused for good. */
export async function counts(): Promise<{ pending: number; failed: number }> {
  const { sessions, sets } = await unsent();
  const all = [...sessions, ...sets];
  const failed = all.filter((r) => r.failed !== null).length;
  return { pending: all.length - failed + (await countDeletes()), failed };
}

const knownOf = (record: SessionRecord, sets: SetRecord[]): Known => ({
  here: record.state.status,
  unsent: isUnsent(record, sets),
  reopened: Boolean(record.reopened),
  server: serverCopy(record)?.status ?? null,
});

/** A workout on this phone, what is known about it, and the state it is in by that. */
export interface Here {
  state: WorkoutState;
  known: Known;
  is: State;
}

/**
 * A kept workout with its sets, read as this version reads them (offline/upgrade.ts), and finished
 * if that is its state although it was going on when it was last saved here.
 */
function joined(record: SessionRecord, sets: SetRecord[]): Here {
  const kept = {
    ...readWorkout(record.state),
    sets: Object.fromEntries(sets.map((r) => [r.id, readSet(r.set)])),
  };
  const known = knownOf(record, sets);
  const finished = stateOf(known) === "finished";
  const state = settleLoaded(
    finished ? endedElsewhere(kept, serverCopy(record)?.endedAt ?? null) : kept,
  );
  // Read as finished although kept active (an older version's "all done"): not sent yet.
  const upgraded = state.sessionUpdatedAt !== record.state.sessionUpdatedAt;
  if (upgraded) Object.assign(known, { here: state.status, unsent: true });
  return { state, known, is: stateOf(known) };
}

/** The workout as this device last saved it, sets included; null if it has none. */
export async function loadSession(sessionId: string): Promise<WorkoutState | null> {
  const id = await currentSessionId(sessionId);
  const database = await db();
  const kept = await database.get("sessions", id);
  const [record] = await theirs(kept ? [kept] : []);
  if (!record) return null;
  return joined(record, await database.getAllFromIndex("sets", "sessionId", id)).state;
}

/** Every workout on this device. */
export async function listWorkouts(): Promise<Here[]> {
  const database = await db();
  const sessions = await theirs(await database.getAll("sessions"));
  return Promise.all(
    sessions.map(async (record) =>
      joined(record, await database.getAllFromIndex("sets", "sessionId", record.id)),
    ),
  );
}

/** The state of every workout this phone knows of, also of those the user deleted here. */
export async function statesHere(): Promise<ReadonlyMap<string, State>> {
  const states = new Map((await listWorkouts()).map(({ state, is }) => [state.sessionId, is]));
  for (const id of await deletedByUser()) states.set(id, "deleted"); // in the marks, not the stores
  return states;
}

/** Whether anything of this workout has not reached the server yet. */
export async function hasUnsynced(sessionId: string): Promise<boolean> {
  const id = await currentSessionId(sessionId);
  const database = await db();
  const record = await database.get("sessions", id);
  return isUnsent(record, await database.getAllFromIndex("sets", "sessionId", id));
}

/** Whether the server has this session record as it is now (its status and times). */
export async function sessionSent(sessionId: string): Promise<boolean> {
  const id = await currentSessionId(sessionId);
  return (await (await db()).get("sessions", id))?.synced === 1;
}

/** The id a session has now (after an `id_conflict` rename), or the id itself. */
export async function currentSessionId(sessionId: string): Promise<string> {
  return currentId((await db()).transaction("meta").store, sessionId);
}

/** Take a workout and its sets out of the stores; returns what was there. */
async function takeOut(tx: Saving, id: string) {
  const session = (await tx.objectStore("sessions").get(id)) ?? null;
  const sets = await tx.objectStore("sets").index("sessionId").getAll(id);
  await tx.objectStore("sessions").delete(id);
  for (const set of sets) await tx.objectStore("sets").delete(set.id);
  return { session, sets };
}

const isUnsent = (session: SessionRecord | null | undefined, sets: SetRecord[]) =>
  session?.synced === 0 || sets.some((s) => s.synced === 0);

/**
 * Drop a sent workout and its sets from this device, and mark it (marks.ts). Not if any of it is
 * unsent. That is read in the transaction that deletes, so nothing can be saved in between; it
 * waits for nothing but its own requests, or it would close early. Call it in turn, or use
 * `forgetIfSent`.
 */
export async function drop(sessionId: string): Promise<void> {
  const tx = saving(await db());
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, sessionId);
  const session = await tx.objectStore("sessions").get(id);
  if (isUnsent(session, await tx.objectStore("sets").index("sessionId").getAll(id))) return;
  await takeOut(tx, id);
  // Not here any more: the mark from when it left stands. The `renamed:` pointers stay: saved
  // again under an old id, it would be another workout.
  if (session) await writeMark(meta, id, "sent");
  await tx.done;
  changed();
}

/**
 * Tidy a workout away once the server has it, or deleted it. With anything unsent (waiting or
 * refused) it stays, whatever the caller read before: a set may have been logged since. In turn,
 * so that it sees every change asked for before it.
 */
export const forgetIfSent = (sessionId: string): Promise<void> => inTurn(() => drop(sessionId));

/**
 * Let go of a finished workout the server has just been asked about, also if sets of it were fixed
 * meanwhile: those stay, each alone as `saveAlone` keeps them. So nothing is lost, and if the server
 * has it no more, no set sends it again. It stays if the server lacks the workout's own record.
 * Returns whether it was let go of. Call it in turn.
 */
export async function leaveFixes(sessionId: string): Promise<boolean> {
  const tx = saving(await db());
  const meta = tx.objectStore("meta");
  const id = await currentId(meta, sessionId);
  const session = await tx.objectStore("sessions").get(id);
  const leaves = session?.synced === 1 && session.state.status === "finished";
  if (leaves) {
    const { owner } = session.state;
    const { sets } = await takeOut(tx, id);
    for (const set of sets) {
      if (set.synced === 0) await tx.objectStore("sets").put({ ...set, owner });
    }
    await writeMark(meta, id, "sent");
  }
  await tx.done;
  if (leaves) changed();
  return leaves;
}

// ---- The user deletes a workout (the states are in marks.ts). Call these in turn: they do not
// wait for one themselves. Each returns every id the workout has had here, the current one first,
// as a screen may still hold an old one.

const RENAMED = () => IDBKeyRange.bound("renamed:", "renamed:\uffff");

async function idsOf(tx: Saving, id: string): Promise<string[]> {
  const ids = [id];
  for await (const cursor of tx.objectStore("meta").iterate(RENAMED())) {
    if (cursor.value === id) ids.push(cursor.key.slice("renamed:".length));
  }
  return ids;
}

/**
 * From now on it is not on this phone, and its DELETE waits to be sent. `user` is who the caller
 * takes to be signed in, if they know. Refused if this phone is not theirs, or nobody's: the
 * delete would never be sent.
 */
export async function startDelete(sessionId: string, user?: string): Promise<string[]> {
  let ids: string[] = [];
  await save(async (tx) => {
    const meta = tx.objectStore("meta");
    const me = await userIn(meta);
    if (!me || (user && me !== user)) throw new ClearedMeanwhile();
    const id = await currentId(meta, sessionId);
    ids = await idsOf(tx, id);
    const was = await readMark(meta, id);
    if (isDeleting(was)) return; // asked for already
    const { session, sets } = await takeOut(tx, id);
    const unsure = isUnsent(session, sets);
    const kept = { session, sets, was, unsure, repeatAt: null };
    await writeMark(meta, id, { why: "deleting", id, owner: me, ...kept });
  });
  return ids;
}

/**
 * The server has deleted it, or never had it. `repeatAt`: when to send the DELETE once more, if
 * that is needed and was not done yet. Nothing if it is not being deleted any more (signed out).
 */
export async function endDelete(id: string, repeatAt: number): Promise<string[]> {
  let ids: string[] = [];
  await save(async (tx) => {
    const meta = tx.objectStore("meta");
    const mark = await readMark(meta, id);
    if (!isDeleting(mark)) return;
    ids = await idsOf(tx, id);
    const again = mark.unsure && mark.repeatAt === null;
    await writeMark(meta, id, again ? { ...mark, session: null, sets: [], repeatAt } : "deleted");
    // Its old ids are deleted too, and there is nothing left for a pointer to point at.
    const gone = new Set<unknown>([id, ...mark.sets.map((s) => s.id)]);
    for await (const cursor of meta.iterate(RENAMED())) {
      if (gone.has(cursor.value)) await cursor.delete();
    }
    for (const old of ids.slice(1)) await writeMark(meta, old, "deleted");
  });
  return ids;
}

/** The server refused to delete it: it is on this phone again, exactly as it was. */
export async function undoDelete(id: string): Promise<string[]> {
  let ids: string[] = [];
  await save(async (tx) => {
    const meta = tx.objectStore("meta");
    const mark = await readMark(meta, id);
    if (!isDeleting(mark)) return;
    ids = await idsOf(tx, id);
    if (mark.session) await tx.objectStore("sessions").put(mark.session);
    for (const set of mark.sets) await tx.objectStore("sets").put(set);
    if (mark.was) await writeMark(meta, id, mark.was);
    else await clearMark(meta, id);
  });
  return ids;
}

const PAIN_KEYS = new Set(["pain", "max_pain", "last_max_pain"]);

/**
 * A copy with every pain score (at any depth) set to null, and without a word that a lift is held
 * because of pain, which reveals pain at or above a threshold: the suggestion's `hold_pain` turns
 * into the neutral reason the server also uses, `manual`, and a substitute is held no longer.
 */
function withoutPain<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutPain) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      if (PAIN_KEYS.has(key)) return [key, null];
      if (key === "reason" && v === "hold_pain") return [key, "manual"];
      if (key === "held" && v === "pain") return [key, null];
      return [key, withoutPain(v)];
    }),
  ) as T;
}

/**
 * Health consent withdrawn: no pain score stays on this device (spec §11), neither in logged
 * sets nor in last time's sets inside prepared workouts. Cached prepared workouts and the list of
 * all exercises are dropped (Today asks for them again); stored workouts keep theirs, with pain removed. The remembered user
 * no longer consents, whether or not the server can be asked now.
 */
export function dropAllHealthData(): Promise<void> {
  deviceCleared(); // a prepared workout still on its way may carry pain: it is not kept
  return inTurn(dropStoredPain); // after the saves that wait, which may carry pain as well
}

async function dropStoredPain(): Promise<void> {
  changeHeld(withoutPain);
  const database = await db();
  const tx = database.transaction(["sets", "sessions", "prepared", "meta"], "readwrite");
  for await (const cursor of tx.objectStore("sets")) {
    await cursor.update(withoutPain(cursor.value));
  }
  for await (const cursor of tx.objectStore("sessions")) {
    await cursor.update(withoutPain(cursor.value));
  }
  // A workout being deleted is kept in its mark, for when the server refuses.
  for await (const cursor of tx.objectStore("meta").iterate(ALL_MARKS())) {
    await cursor.update(withoutPain(cursor.value));
  }
  await tx.objectStore("prepared").clear();
  await tx.objectStore("meta").delete(EXERCISES); // last time's pain, and what is held for it
  await tx.done;
  changed();
  // On its own: with the storage full this fails, and must not undo the clearing.
  const after = database.transaction("meta", "readwrite");
  after.done.catch(() => undefined); // what failed is thrown below
  const me = (await after.store.get("me")) as Me | undefined;
  if (me) await after.store.put({ ...me, health_consent: false }, "me");
  await after.done;
}

/** What would be lost if this device were cleared now. */
export interface Unsynced {
  /** Logged sets not on the server (waiting or refused). */
  sets: number;
  /** Workouts whose latest state (say, finished offline) waits to go or could not be stored. */
  workouts: number;
  /** Deletes the server has not confirmed. */
  deletes: number;
}

export async function unsynced(): Promise<Unsynced> {
  const { sessions, sets } = await unsent();
  const unsaved = heldFor((await rememberedUser())?.id).filter((held) => held.failed);
  return {
    sets: sets.length,
    workouts: sessions.filter((s) => s.failed === null).length + unsaved.length,
    deletes: await countDeletes(),
  };
}

// ---- Used by sync.ts once the server has answered

// Each of these reads, compares and writes in one transaction, so a save made while the answer
// is being recorded is either before it (and the stamps differ) or after it: never overwritten.

/** Change what is noted of a session; returns the workout if that is what finished it. */
async function note(
  id: string,
  change: (record: SessionRecord) => SessionRecord | null,
): Promise<WorkoutState | null> {
  const tx = (await db()).transaction(["sessions", "sets"], "readwrite");
  const record = await tx.objectStore("sessions").get(id);
  const noted = record && change(record);
  const sets = await tx.objectStore("sets").index("sessionId").getAll(id);
  if (noted) await tx.objectStore("sessions").put(noted);
  await tx.done;
  if (!noted || joined(record, sets).is === "finished") return null;
  const now = joined(noted, sets);
  return now.is === "finished" ? now.state : null;
}

/** The server's copy as its answers describe it. One given up ("abandoned") is over as well. */
export const copyOf = (session: { status: string; ended_at?: string | null }): ServerCopy => ({
  status: session.status === "active" ? "active" : "finished",
  endedAt: session.ended_at ? new Date(session.ended_at).getTime() : null,
});

/** The version of a session that was sent, to compare with what is here when the answer comes.
 * `reopens`: it told the server of a reopening, or may have (a record of an older version). */
export interface SentSession {
  stamp: number;
  reopens: boolean;
}

/**
 * The server said what it has of a workout. `sent`: in its answer to this version of it, which it
 * has then (a newer save meanwhile stays pending). Without it only a workout going on here has
 * something to learn; one just reopened stays so (`stateOf`).
 * Returns the workout if this is how it finished: `countEnded` (today.ts) counts it.
 */
export function hear(
  id: string,
  server: ServerCopy,
  sent?: SentSession,
): Promise<WorkoutState | null> {
  return note(id, (record) => {
    if (!sent) return record.state.status === "active" ? { ...record, server } : null;
    const same = sent.stamp === record.state.sessionUpdatedAt;
    // Otherwise it was reopened since that was sent: the server has yet to hear of it.
    const reopened = same || sent.reopens ? false : record.reopened;
    const status = same ? ({ synced: 1, failed: null } as const) : {};
    return { ...record, ...status, server, reopened };
  });
}

/** The session is being sent. A reopening may have reached the server, also if no answer comes. */
export const sending = (id: string) =>
  note(id, (record) => (record.reopened ? { ...record, reopened: "sent" } : null));

/** The server refused this version of the session for good, so also the reopening it carried. */
export const refuse = (id: string, stamp: number, failed: string) =>
  note(id, (record) =>
    record.state.sessionUpdatedAt === stamp
      ? { ...record, synced: 0, failed, reopened: false }
      : null,
  );

/**
 * A set was refused because the server has no such session (deleted there, or never arrived):
 * send the session again, once. False if it was already sent again, or is not on this device.
 */
export async function resendSession(sessionId: string): Promise<boolean> {
  const tx = (await db()).transaction("sessions", "readwrite");
  const record = await tx.store.get(sessionId);
  const again = !!record && !record.resent && record.failed === null;
  if (record && again) {
    await tx.store.put({ ...record, synced: 0, resent: true });
  }
  await tx.done;
  return again;
}

/**
 * The server answered for this version of the set: stored (`failed` null), stored without its
 * pain score (`dropPain`), or refused for good (`failed` code). A set here without its workout
 * (`saveAlone`) leaves this phone once the server has it, or has no such workout any more: any
 * version of it then. Returns whether it left for that reason.
 */
export async function settleSet(
  id: string,
  sent: { stamp: number; sessionId: string },
  answer: { failed: string | null; dropPain: boolean },
): Promise<boolean> {
  const tx = (await db()).transaction(["sets", "sessions"], "readwrite");
  const sets = tx.objectStore("sets");
  const record = await sets.get(id);
  let gone = false;
  if (record) {
    const alone = !(await tx.objectStore("sessions").get(record.sessionId));
    const set = answer.dropPain ? { ...record.set, pain: null } : record.set;
    const same = record.set.updatedAt === sent.stamp && record.sessionId === sent.sessionId;
    gone = alone && answer.failed === "unknown_session";
    if (gone || (alone && same && !answer.failed)) {
      await sets.delete(id);
    } else if (same) {
      const synced = answer.failed ? 0 : 1;
      await sets.put({ ...record, set, synced, failed: answer.failed });
    } else if (answer.dropPain) {
      // Changed meanwhile: still pending, but a dropped pain score must not come back.
      await sets.put({ ...record, set });
    }
  }
  await tx.done;
  return gone;
}

/**
 * `id_conflict`: the id belongs to someone else. Move the set to `newId` and send it again, once;
 * a second conflict marks it failed. So does the first for a set here without its workout: its id
 * came from the server, and under a new one it would be a second set there. Returns whether it was
 * moved.
 */
export async function renameSet(oldId: string, newId: string): Promise<boolean> {
  const tx = (await db()).transaction(["sets", "sessions", "meta"], "readwrite");
  const sets = tx.objectStore("sets");
  const record = await sets.get(oldId);
  if (!record) return false;
  const session = await tx.objectStore("sessions").get(record.sessionId);
  if (record.renamed || !session) {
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
  const pointing = SET_POINTERS.filter((pointer) => session.state[pointer] === oldId);
  if (pointing.length > 0) {
    for (const pointer of pointing) session.state[pointer] = newId;
    await tx.objectStore("sessions").put(session);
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
    server: undefined,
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
