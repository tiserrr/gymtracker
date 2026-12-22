// Why a workout is no longer on this phone, kept in `meta` as `left:<session id>`. Its screen may
// still be open, here or in another tab, and save again; the mark says what to do then.
//
//   "sent"     tidied away because the server has it. A save brings it back whole: every set, not
//              only the changed one, or a reload would show the others as still to do.
//   "deleted"  the user deleted it. A save is refused (`WorkoutDeleted`): a late one must not
//              create it again.
//
// The one rule:
//   written    in the transaction that removes the workout from this phone (queue.ts, `drop`)
//   read       in the transaction that saves it (queue.ts), and when the server is asked something
//              (`deletedHere`), to know what the answer can prove
//   cleared    "sent": in the transaction that puts the workout back on this phone.
//              "deleted": when an answer has the workout on the server again (`onServerAgain`),
//              say because another device still had it open. Only if the mark was there when that
//              was asked: an answer asked for before the delete proves nothing.
//              Both: when the device is cleared, with everything else.
import { db } from "./db";

export type Mark = "sent" | "deleted";

/** The `meta` store of a transaction under way. */
interface Meta {
  get(key: string): Promise<unknown>;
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

/** The workouts marked "deleted" now: read it before asking the server, for `onServerAgain`. */
export async function deletedHere(): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  const tx = (await db()).transaction("meta");
  for await (const cursor of tx.store.iterate(IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`))) {
    if (cursor.value === "deleted") ids.add(cursor.key.slice(PREFIX.length));
  }
  return ids;
}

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
