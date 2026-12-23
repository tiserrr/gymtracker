// Which item's sheet is open on the phone. An item can go while its sheet is open: removed on
// another device, or a superset undone, which goes back to the exercise it was made from.
import { useEffect, useEffectEvent, useState } from "react";

import { findItem, type ItemPlace } from "./ops";
import { usePlan } from "./planContext";
import { neighbourOf } from "./weekFocus";

/** Where to go on when an item goes: the row beside it, if there is one, and its workout. */
interface GoOn {
  next: string | null;
  workoutId: string;
}

interface OpenItem {
  id: string;
  /** The exercise a new superset was made from: shown before the superset is there and after. */
  was?: string;
  /** Worked out while it is there. */
  goOn?: GoOn;
}

export function useOpenItem(onGone: (next: string | null, workoutId: string) => void): {
  place: ItemPlace | undefined;
  openItem: (item: Pick<OpenItem, "id" | "was"> | null) => void;
} {
  const doc = usePlan().plan.document;
  const [open, setOpen] = useState<OpenItem | null>(null);
  const [gone, setGone] = useState<GoOn | null>(null);
  const before = open?.was ? findItem(doc, open.was) : undefined;
  const place = (open && findItem(doc, open.id)) ?? before;

  if (open && place) {
    const goOn = { next: neighbourOf(doc, place.item.id), workoutId: place.workout.id };
    const known = open.goOn?.next === goOn.next && open.goOn.workoutId === goOn.workoutId;
    if (!known) setOpen({ ...open, goOn });
  } else if (open) {
    setOpen(null);
    setGone(open.goOn ?? null);
  }

  const goOn = useEffectEvent(onGone);
  useEffect(() => {
    if (gone) goOn(gone.next, gone.workoutId);
  }, [gone]);
  return { place, openItem: setOpen };
}
