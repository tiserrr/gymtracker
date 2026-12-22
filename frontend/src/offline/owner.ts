// Whose a workout is. Everything of a workout has one owner, noted when it is made: the state (also
// in memory, on its screen and while it waits to be saved), each set in the queue, and a delete
// (marks.ts). Who is signed in is who this phone remembers (`rememberedUser`), which the tabs share
// and which is known without signal.
//
// What does not belong to them, or to nobody known, is not shown, counted, saved or sent. The
// owner is unknown only for what a version before this one left (`giveOwners` in upgrade.ts).
import type { SessionRecord, SetRecord } from "./db";

/** The one rule: whether something of this owner is `user`'s. */
export const belongsTo = (owner: string | undefined, user: string | undefined): boolean =>
  owner !== undefined && owner === user;

export const ownerOf = (record: SessionRecord | SetRecord): string | undefined =>
  "state" in record ? record.state.owner : record.owner;
