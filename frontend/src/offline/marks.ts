// Why a workout is no longer on this phone, kept in `meta` as `left:<session id>`. Its screen may
// still be open, here or in another tab, and save again; the mark says what to do then.
//
//   "sent"     tidied away because the server has it. A save brings it back whole: every set, not
//              only the changed one, or a reload would show the others as still to do.
//   "deleted"  the user deleted it. A save is refused (`WorkoutDeleted`): a late one must not
//              create it again.
//   deleting   the user deleted it, and the server has not confirmed it (`Deleting`). A save is
//              refused as well. The workout is kept inside the mark, not in the stores, so
//              nothing that sends, counts or lists workouts can see it. What was worked out from
//              it before, and answers of a server that still has it, ask `deletedByUser`.
//
//   here --tap--> deleting --204, 404--> "deleted"       (sync.ts sends the DELETE)
//     ^              |  no answer, signed out, busy, broken: it stays, also after a restart
//     +--- refused --+
//
// The one rule:
//   written    in the transaction that removes the workout from this phone (queue.ts: `drop`,
//              `startDelete`, `endDelete`)
//   read       in the transaction that saves it (queue.ts), and when the server is asked something
//              (`deletedHere`), to know what the answer can prove
//   cleared    "sent": in the transaction that puts the workout back on this phone.
//              "deleted": when an answer has the workout on the server again (`onServerAgain`),
//              say because another device still had it open. Only if the mark was there when that
//              was asked: an answer asked for before the delete proves nothing.
//              deleting: when the server refuses, in the transaction that puts the workout back.
//              An answer that has the workout proves nothing: the server has yet to delete it.
//              Both: when the device is cleared, with everything else.
import { db, type SessionRecord, type SetRecord } from "./db";
import type { MetaStore } from "./owner";

/** A workout the user deleted that the server may still have. */
export interface Deleting {
  why: "deleting";
  id: string;
  /** Who asked for it: it is sent only while they are signed in. */
  owner: string;
  /** The workout as it was, for when the server refuses (null: it was not on this phone). */
  session: SessionRecord | null;
  sets: SetRecord[];
  /** The mark it had before, for the same reason. */
  was: "sent" | "deleted" | null;
  /**
   * Some of it was unsent at the tap. It may have been in a sync that got no answer, which the
   * server can still handle after the DELETE: so the DELETE is sent once more after a while.
   */
  unsure: boolean;
  /** The server has confirmed it, and nothing is kept here any more: when to send it once more. */
  repeatAt: number | null;
}

export type Mark = "sent" | "deleted" | Deleting;

export const isDeleting = (mark: Mark | null): mark is Deleting =>
  mark !== null && typeof mark === "object";

/** Whether the user deleted it, confirmed or not: nothing may store or send it. */
export const byUser = (mark: Mark | null) => mark === "deleted" || isDeleting(mark);

interface Meta extends MetaStore {
  put(value: unknown, key: string): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

const PREFIX = "left:";
const markKey = (id: string) => PREFIX + id;

export const readMark = async (meta: Meta, id: string) =>
  ((await meta.get(markKey(id))) as Mark | undefined) ?? null;

export async function writeMark(meta: Meta, id: string, mark: Mark): Promise<void> {
  await meta.put(mark, markKey(id));
}

export async function clearMark(meta: Meta, id: string): Promise<void> {
  await meta.delete(markKey(id));
}

/** Every mark's key. */
export const ALL_MARKS = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`);

async function marked(test: (mark: Mark) => boolean): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  const tx = (await db()).transaction("meta");
  for await (const cursor of tx.store.iterate(ALL_MARKS())) {
    if (test(cursor.value as Mark)) ids.add(cursor.key.slice(PREFIX.length));
  }
  return ids;
}

/** The workouts marked "deleted" now: read it before asking the server, for `onServerAgain`. */
export const deletedHere = () => marked((mark) => mark === "deleted");

/** The workouts the user deleted that the server may still have: shown and counted nowhere. */
export const beingDeleted = () => marked(isDeleting);

/** Every workout the user deleted here, confirmed or not: not shown, counted or sent, whatever a
 * list read a moment ago or an answer of the server still has. */
export const deletedByUser = () => marked(byUser);

/** Every delete the server has not confirmed for good. */
export async function deletes(): Promise<Deleting[]> {
  const marks = (await (await db()).getAll("meta", ALL_MARKS())) as Mark[];
  return marks.filter(isDeleting);
}

/** How many deletes still wait for a first answer. */
export const countDeletes = async () =>
  (await deletes()).filter(({ repeatAt }) => repeatAt === null).length;

/** The server has these workouts; `deletedThen` is `deletedHere` from before it was asked. */
export async function onServerAgain(
  ids: string[],
  deletedThen: ReadonlySet<string>,
): Promise<void> {
  const back = ids.filter((id) => deletedThen.has(id));
  if (back.length === 0) return;
  const tx = (await db()).transaction("meta", "readwrite");
  for (const id of back) await clearMark(tx.store, id);
  await tx.done;
}

/** A save refused because the user deleted the workout. */
export class WorkoutDeleted extends Error {
  constructor() {
    super("workout_deleted");
    this.name = "WorkoutDeleted";
  }
}
