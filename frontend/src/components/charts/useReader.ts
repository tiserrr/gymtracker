// Reading exact values off a chart (spec §6), the same for lines and columns: hover, tap, focus
// and the arrow keys choose one value; leaving, blur, a tap elsewhere and Escape let go of it.
import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useState } from "react";

/** `count` values; `nearest` finds the one under a place in the drawing, in px. */
export function useReader(
  holder: RefObject<HTMLElement | null>,
  count: number,
  nearest: (x: number, y: number) => number,
) {
  const [chosen, setChosen] = useState<number | null>(null);
  // The chart can get fewer values (another period) while one is being read: let go of it for good.
  const gone = chosen !== null && chosen >= count;
  if (gone) setChosen(null);
  const active = gone ? null : chosen;
  const reading = active !== null;

  useEffect(() => {
    if (!reading) return;
    // On the document: a value shown by hover has no focus, and Escape must hide it too. It stops
    // there, so that a sheet around the chart does not close with the same key press.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setChosen(null);
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!holder.current?.contains(event.target as Node)) setChosen(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [reading, holder]);

  const last = count - 1;
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setChosen(nearest(event.clientX - box.left, event.clientY - box.top));
  };

  const handlers = {
    onKeyDown: (event: KeyboardEvent) => {
      // With a modifier the key belongs to the browser (Cmd and left is "back").
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // With nothing read (after Escape) the arrows start again at the newest value.
      const next = new Map([
        ["ArrowLeft", active === null ? last : Math.max(0, active - 1)],
        ["ArrowRight", active === null ? last : Math.min(last, active + 1)],
        ["Home", 0],
        ["End", last],
      ]).get(event.key);
      if (next === undefined) return;
      event.preventDefault();
      setChosen(next);
    },
    // Starts on the newest value, unless a tap has just chosen another.
    onFocus: () => setChosen((at) => at ?? last),
    onBlur: () => setChosen(null),
    onPointerDown: point,
    onPointerMove: point,
    onPointerLeave: (event: PointerEvent) => {
      // A finger "leaves" when it lifts; the value it chose stays to be read.
      if (event.pointerType !== "touch") setChosen(null);
    },
    // The finger turned out to be scrolling the page.
    onPointerCancel: () => setChosen(null),
  };
  return { active, handlers };
}
