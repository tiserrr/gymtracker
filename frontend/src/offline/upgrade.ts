// Reading what an older version of the app kept on this device (Review Focus 5): an installed
// app keeps its IndexedDB across updates, so a kept answer may lack fields added since. Each
// reader fills them with "nothing known". Plan 2 adds the other stores.
import type { Today } from "../api/queries";

/** A kept Today answer; versions before the waiting workout kept no week. */
export function readToday(kept: unknown): Today {
  return { week: [], next: null, done_this_week: 0, ...(kept as Partial<Today>) } as Today;
}
