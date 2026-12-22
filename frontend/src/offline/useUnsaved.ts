// Whether the last change to this workout could not be stored on this phone.
import { useSyncExternalStore } from "react";

import { isUnsaved, onUnsavedChange } from "./unsaved";

export function useUnsaved(sessionId: string): boolean {
  return useSyncExternalStore(onUnsavedChange, () => isUnsaved(sessionId));
}
