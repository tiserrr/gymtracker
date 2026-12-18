// Whether logged sets have reached the server, for the line in the workout's top bar (spec §9.3:
// "the user can see when something hasn't synced yet").
import { useSyncExternalStore } from "react";

import { type SyncStatus, syncer } from "./sync";

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(syncer.subscribe, syncer.status);
}
