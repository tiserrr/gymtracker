// The workouts with changes that are not stored on this phone yet, by session id: each from the
// moment a save is asked for until it works. Most stay for some milliseconds. When a save fails
// (storage full or blocked), what is held here is nowhere else, so it is shown when the workout
// is opened again and tried again after a pause (workoutStore.ts), also once its screen is gone.
// Dropped when the server has deleted the workout for the user, or the device is emptied. In
// memory only: closing or reloading the tab loses it.
import type { WorkoutState } from "../features/workout/workoutMachine";
import { belongsTo } from "./owner";

export interface Unsaved {
  /** The last change asked for: `after` is the newest state of the workout. */
  before: WorkoutState | null;
  after: WorkoutState;
  /** Saves asked for and not ended yet. */
  waiting: number;
  /**
   * Why the last save failed: "storage", so it is worth another try, or "deleted", as the user
   * deleted the workout (say, in another tab) and it must not come back.
   */
  failed: "storage" | "deleted" | null;
  /** After a failure, the workout as last stored: the next save writes every set changed since
   * (null: all). */
  from: WorkoutState | null;
  /** After a failure: a change that failed made it active again after it was finished here. */
  reopened: boolean;
}

const list = new Map<string, Unsaved>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** A save of this change is asked for: hold it until `saveEnded`. */
export function hold(before: WorkoutState | null, after: WorkoutState): Unsaved {
  const id = after.sessionId;
  const old = list.get(id) ?? { waiting: 0, failed: null, from: null, reopened: false };
  const entry: Unsaved = Object.assign(old, { before, after });
  entry.waiting += 1;
  list.set(id, entry);
  return entry;
}

/** A save of it worked (`failed` null) or not. Stored, with no newer one waiting, it goes. */
export function saveEnded(entry: Unsaved, failed: Unsaved["failed"]): void {
  entry.waiting -= 1;
  entry.failed = failed;
  if (!failed && entry.waiting === 0 && isHeld(entry)) list.delete(entry.after.sessionId);
  changed();
}

/** False once it was dropped. */
export const isHeld = (entry: Unsaved) => list.get(entry.after.sessionId) === entry;

/** What of `user`'s can still be saved, so what opening a workout shows. */
export const heldFor = (user: string | undefined): Unsaved[] =>
  [...list.values()].filter(
    ({ failed, after }) => failed !== "deleted" && belongsTo(after.owner, user),
  );

/** Those worth another try: the last save failed, and no newer one waits. */
export const toRetry = (): Unsaved[] =>
  [...list.values()].filter(({ failed, waiting }) => failed === "storage" && waiting === 0);

/** Whether the last change to this workout could not be stored. */
export const isUnsaved = (sessionId: string) => Boolean(list.get(sessionId)?.failed);

/** How many workouts have changes that could not be stored, and still may be. */
export const countUnsaved = () =>
  [...list.values()].filter(({ failed }) => failed === "storage").length;

/** Change every state held, as the stored ones are (health consent withdrawn). */
export function changeHeld(change: (state: WorkoutState) => WorkoutState): void {
  for (const entry of list.values()) {
    entry.before = entry.before && change(entry.before);
    entry.after = change(entry.after);
    entry.from = entry.from && change(entry.from);
  }
}

/** The user deleted the workout, which has these ids: what is held is not tried or shown again. */
export const holdBack = (ids: string[]) => refail(ids, "storage", "deleted");

/** The server refused to delete it: what was held back is worth another try. */
export const holdOn = (ids: string[]) => refail(ids, "deleted", "storage");

function refail(ids: string[], from: Unsaved["failed"], to: Unsaved["failed"]): void {
  for (const id of ids) {
    const entry = list.get(id);
    if (entry && entry.failed === from) entry.failed = to;
  }
  changed();
}

export function clearUnsaved(...sessionIds: string[]): void {
  for (const id of sessionIds) list.delete(id);
  changed();
}

/** This user is signed in here now: what was not saved of anyone else goes. */
export const keepUnsavedOf = (user: string): void =>
  clearUnsaved(
    ...[...list.values()]
      .filter(({ after }) => !belongsTo(after.owner, user))
      .map(({ after }) => after.sessionId),
  );

/** The device was emptied: what was not saved belongs to nobody here any more. */
export function clearAllUnsaved(): void {
  list.clear();
  changed();
}

export function onUnsavedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
