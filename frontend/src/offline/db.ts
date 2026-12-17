// This device's storage for training without signal (spec §9.3), in IndexedDB via `idb`.
//
//   prepared  key `${planId}:${workoutId}`: a prepared workout, so one can start offline
//   sessions  by id: a workout's state (reducer state without its sets) plus its sync status
//   sets      by id: each logged set plus its sync status; indexes `synced` and `sessionId`
//   meta      key-value: the signed-in user (no tokens), today's answer, renamed ids
//
// `synced` is 0 or 1 rather than a boolean because IndexedDB cannot index booleans. An item the
// server refused for good keeps `synced: 0` and gets a `failed` code; it is not sent again.
//
// Pain scores live here (in the sets), so everything is cleared when the user signs out, leaves
// the demo or deletes the account, and pain is removed when health consent is withdrawn.
import { type DBSchema, type IDBPDatabase, openDB } from "idb";

import type { components } from "../api/schema";
import type {
  LoggedSet,
  PreparedWorkout,
  WorkoutState,
} from "../features/workout/workoutMachine";
import { readPrepared } from "./upgrade";

type Me = components["schemas"]["Me"];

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
}

export interface SetRecord extends SyncFields {
  id: string;
  sessionId: string;
  set: LoggedSet;
}

export interface PreparedRecord {
  key: string;
  prepared: PreparedWorkout;
  savedAt: number;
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
/** Where Task 15 kept workouts before IndexedDB; read once by the migration, then removed. */
export const LEGACY_WORKOUT_PREFIX = "gt.workout.";

let opening: Promise<OfflineDB> | null = null;

export function db(): Promise<OfflineDB> {
  opening ??= openDB<OfflineSchema>(DB_NAME, DB_VERSION, {
    upgrade(database) {
      database.createObjectStore("prepared", { keyPath: "key" });
      database.createObjectStore("sessions", { keyPath: "id" }).createIndex("synced", "synced");
      const sets = database.createObjectStore("sets", { keyPath: "id" });
      sets.createIndex("synced", "synced");
      sets.createIndex("sessionId", "sessionId");
      database.createObjectStore("meta");
    },
  });
  return opening;
}

export const preparedKey = (planId: string, workoutId: string) => `${planId}:${workoutId}`;

export async function cachePrepared(
  planId: string,
  workoutId: string,
  prepared: PreparedWorkout,
): Promise<void> {
  await (await db()).put("prepared", {
    key: preparedKey(planId, workoutId),
    prepared,
    savedAt: Date.now(),
  });
}

export async function cachedPrepared(
  planId: string,
  workoutId: string,
): Promise<PreparedWorkout | null> {
  const record = await (await db()).get("prepared", preparedKey(planId, workoutId));
  return record ? readPrepared(record.prepared) : null;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("meta", key)) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put("meta", value, key);
}

/**
 * Remember who is signed in, so the app opens without signal. Kept without the CSRF token: no
 * token is stored on the device, and a fresh one is fetched before anything is sent.
 * If someone else signed in on this device, the previous user's offline data goes first, so it
 * can never be synced into the wrong account.
 */
export async function rememberUser(me: Me): Promise<void> {
  const previous = await getMeta<Me>("me");
  if (previous && previous.id !== me.id) await clearOfflineData();
  await setMeta("me", { ...me, csrf_token: "" });
}

/** Who was signed in when the app last reached the server (without the CSRF token). */
export const rememberedUser = () => getMeta<Me>("me");

function removeLegacyCopies(): void {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(LEGACY_WORKOUT_PREFIX)) keys.push(key);
  }
  for (const key of keys) localStorage.removeItem(key);
}

/** Forget every workout, set and cached answer on this device (sign-out, demo, deletion). */
export async function clearOfflineData(): Promise<void> {
  const database = await db();
  const tx = database.transaction(["prepared", "sessions", "sets", "meta"], "readwrite");
  await Promise.all([
    tx.objectStore("prepared").clear(),
    tx.objectStore("sessions").clear(),
    tx.objectStore("sets").clear(),
    tx.objectStore("meta").clear(),
    tx.done,
  ]);
  removeLegacyCopies();
}
