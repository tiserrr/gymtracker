// The workouts whose last change this phone could not store (storage full or blocked), by session
// id. A workout is on the list until a save of it works, the user deletes it or leaves it anyway,
// or the device is emptied. It lives in memory: what is on it is nowhere else.
import type { WorkoutState } from "../features/workout/workoutMachine";

export interface Unsaved {
  /** The workout as last stored: the next save writes every set that changed since (null: all). */
  from: WorkoutState | null;
  /** A change that failed made it active again after it was finished here. */
  reopened: boolean;
}

const list = new Map<string, Unsaved>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

export const unsavedOf = (sessionId: string) => list.get(sessionId);
export const isUnsaved = (sessionId: string) => list.has(sessionId);
export const anyUnsaved = () => list.size > 0;

export function setUnsaved(sessionId: string, unsaved: Unsaved): void {
  list.set(sessionId, unsaved);
  changed();
}

export function clearUnsaved(...sessionIds: string[]): void {
  for (const id of sessionIds) list.delete(id);
  changed();
}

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
