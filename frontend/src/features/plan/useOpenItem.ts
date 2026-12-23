// Which item's sheet is open on the phone. An item can go while its sheet is open: removed on
// another device, or a superset undone, which goes back to the exercise it was made from.
import { useState } from "react";

import { findItem, type ItemPlace } from "./ops";
import { usePlan } from "./planContext";

interface OpenItem {
  id: string;
  /** The exercise a new superset was made from: shown until the superset is there. */
  was?: string;
  /** It has been on the screen, so when it is not there any more it has gone. */
  seen?: boolean;
}

export function useOpenItem(onGone: () => void): {
  place: ItemPlace | undefined;
  openItem: (item: OpenItem | null) => void;
} {
  const doc = usePlan().plan.document;
  const [open, setOpen] = useState<OpenItem | null>(null);
  const itself = open ? findItem(doc, open.id) : undefined;
  const before = open?.was ? findItem(doc, open.was) : undefined;

  if (open && itself && !open.seen) setOpen({ ...open, seen: true });
  const toCome = before && !open?.seen;
  if (open && !itself && !toCome) {
    setOpen(before ? { id: open.was! } : null);
    if (!before) onGone();
  }
  return { place: itself ?? before, openItem: setOpen };
}
