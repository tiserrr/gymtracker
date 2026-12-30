// One short note for the whole app, shown by <Notices /> in the app shell. A screen can leave
// and its note still shows: a settings save that fails after the user has moved on still says so.
import { useSyncExternalStore } from "react";

export interface Notice {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** What the action is about, for `dismissUndo`: the skipped exercise, or the set taken out. */
  about?: string;
}

let current: Notice | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Show a note, in place of the one showing now. */
export function showNotice(notice: Omit<Notice, "id">): void {
  current = { ...notice, id: nextId++ };
  emit();
}

/** Take the note away, if it is still the one with this id. */
export function dismissNotice(id: number): void {
  if (current?.id !== id) return;
  current = null;
  emit();
}

/**
 * Take the note away if it offers an action (Undo) that no longer fits what is on screen; with
 * `about` only if it is about that.
 */
export function dismissUndo(about?: string): void {
  if (current?.onAction && (about === undefined || current.about === about)) clearNotices();
}

/** Take away whatever note shows (between tests). */
export function clearNotices(): void {
  current = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNotice(): Notice | null {
  return useSyncExternalStore(subscribe, () => current);
}
