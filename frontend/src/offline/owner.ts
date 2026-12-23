// Whose a workout is. Everything of a workout has one owner, noted when it is made: in its state (also
// in memory, on its screen and while it waits to be saved), which its sets go by, and in a delete
// (marks.ts). An answer kept for later is of who asked for it (`Ask.user`). Who is signed in is who this phone remembers (`rememberedUser`), which the tabs share
// and which is known without signal.
//
// What does not belong to them, or to nobody known, is not shown, counted, saved or sent. The
// owner is unknown only for what a version before this one left (`giveOwners` in upgrade.ts).
import type { Me } from "../api/client";
import { ClearedMeanwhile } from "./clearings";

/** The `meta` store of a transaction under way. */
export interface MetaStore {
  get(key: string): Promise<unknown>;
}

/** Who this phone remembers, read in a transaction under way. */
export const userIn = async (meta: MetaStore): Promise<string | undefined> =>
  ((await meta.get("me")) as Me | undefined)?.id;

/** The one rule: whether something of this owner is `user`'s. */
export const belongsTo = (owner: string | undefined, user: string | undefined): boolean =>
  owner !== undefined && owner === user;

/**
 * Throws unless `owner` is who is signed in. `meta` is of the transaction that writes: another tab
 * may sign someone else in at any moment.
 */
export async function onlyIfOf(owner: string | undefined, meta: MetaStore): Promise<void> {
  if (!belongsTo(owner, await userIn(meta))) throw new ClearedMeanwhile();
}
