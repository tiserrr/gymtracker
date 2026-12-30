// What the phone knows when it asks the server something it will keep. An answer may arrive late:
// after a workout was sent, after a newer answer, or after the user signed out. When it arrives
// says nothing about what it counts; what was true when it was ASKED does:
//
//   sent      finished workouts the server had by then. The answer had to know them, so the phone
//             adds none of them, also when the answer leaves one out (deleted on another phone,
//             or older than the workouts it lists).
//   order     an answer asked earlier than the one kept is not kept (`isOlder`).
//   clearing  the device was cleared since (signed out, account deleted, health consent
//             withdrawn): the answer may carry pain, and is dropped.
//   user      who was signed in: the answer is kept only while they are (owner.ts), whichever
//             tab changed that.
import { EXERCISES, foldedIds, getMeta, rememberedUser } from "./db";
import { clearings } from "./clearings";
import type { KeptExercises } from "./exerciseList";
import { beingDeleted, deletedHere } from "./marks";
import { listWorkouts } from "./queue";
import type { KeptBoard, KeptToday } from "./today";

export interface Ask {
  /** Later asks have higher numbers (within this page: no request outlives it). */
  order: number;
  /** When it was asked, to order copies kept of different workouts, also from earlier visits. */
  at: number;
  clearing: number;
  user: string | undefined;
  /** Finished workouts, by session id, that the server had. */
  sent: ReadonlySet<string>;
  /** Workouts that were finished here, or just reopened: one of them going on by the time the
   * answer comes was reopened since, which the answer cannot know. */
  done: ReadonlySet<string>;
  /** Workouts deleted here by then: an answer that has one shows it is there again (marks.ts). */
  deleted: ReadonlySet<string>;
}

let asked = 0;

/** Call it right before the request. */
export async function ask(): Promise<Ask> {
  const mine = { order: ++asked, at: Date.now(), clearing: clearings() };
  const user = (await rememberedUser())?.id;
  // The kept answers first: a workout sent and let go of between the two reads is then still
  // known here, never the other way round.
  const [today, board, exercises, inPrepared, deleted] = await Promise.all([
    getMeta<Partial<KeptToday>>("today"),
    getMeta<KeptBoard>("board"),
    getMeta<KeptExercises>(EXERCISES),
    foldedIds(),
    deletedHere(),
  ]);
  const here = await listWorkouts();
  const leaving = await beingDeleted();
  // Counted here in a kept answer, but no longer on this phone: it was let go of once sent. One
  // being deleted left for another reason, and may never have been sent.
  const counted = [
    ...Object.keys(today?.finished ?? {}),
    ...Object.keys(board?.folds ?? {}),
    ...Object.keys(exercises?.folds ?? {}),
    ...inPrepared,
  ].filter((id) => !leaving.has(id));
  const ids = new Set(here.map(({ state }) => state.sessionId));
  const idsOf = (found: typeof here) => found.map(({ state }) => state.sessionId);
  // Finished again after a reopening the server has not heard of: it still has the workout.
  const done = here.filter(({ is }) => is === "finished" || is === "reopened");
  const finished = done.filter(({ is, known }) => is === "finished" && known.server === "finished");
  return {
    ...mine,
    user,
    sent: new Set([...idsOf(finished), ...counted.filter((id) => !ids.has(id))]),
    done: new Set(idsOf(done)),
    deleted,
  };
}

const kept = new Map<string, number>();
let outdated = 0;

/** A workout was deleted on the server: what was asked before that may still count it. */
export function outdateAsks(): void {
  outdated = asked;
}

/** Whether what is kept under `key` is newer than this ask's answer. */
export function isOlder(key: string, { order }: Ask): boolean {
  return order <= outdated || (kept.get(key) ?? 0) > order;
}

/** Note that this ask's answer is now the one kept under `key`. */
export function nowKept(key: string, { order }: Ask): void {
  kept.set(key, order);
}
