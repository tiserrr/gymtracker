// Edit adds buttons to every day, so what the user was looking at would move down by all those
// above it. Chrome holds the place by itself, Safari does not: so it is done here for both (and
// `overflow-anchor` is off in plan.css).
import { type RefObject, useLayoutEffect, useRef } from "react";

/** Call the result just before a change of layout: the first row on the screen stays put. */
export function useKeepPlace(root: RefObject<HTMLElement | null>): () => void {
  const held = useRef<{ row: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!held.current) return;
    const { row, top } = held.current;
    held.current = null;
    const moved = row.getBoundingClientRect().top - top;
    if (moved !== 0) window.scrollBy(0, moved);
  });
  return () => {
    const rows = [...(root.current?.querySelectorAll("[data-item-id]") ?? [])];
    const row = rows.find((one) => one.getBoundingClientRect().bottom > 0);
    held.current = row ? { row, top: row.getBoundingClientRect().top } : null;
  };
}
