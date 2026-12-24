// How wide a chart is and how large its text, in px. The drawing follows both: a resized window,
// and a reader who sets larger text.
import { type RefObject, useEffect, useState } from "react";

export interface ChartSize {
  width: number;
  /** The text size (0.8125rem in styles/charts.css). */
  em: number;
}

/** Until measured, and in jsdom, which has no ResizeObserver. */
const DEFAULT: ChartSize = { width: 640, em: 13 };

/** `ruler` is an empty element one em wide: its width is the text size. */
export function useChartSize(
  holder: RefObject<HTMLElement | null>,
  ruler: RefObject<HTMLElement | null>,
): ChartSize {
  const [size, setSize] = useState(DEFAULT);
  useEffect(() => {
    if (!holder.current || !ruler.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        // A chart inside something hidden measures 0: keep the last real size.
        if (contentRect.width === 0) continue;
        const name = target === ruler.current ? "em" : "width";
        const px = name === "em" ? contentRect.width : Math.floor(contentRect.width);
        setSize((before) => (before[name] === px ? before : { ...before, [name]: px }));
      }
    });
    observer.observe(holder.current);
    observer.observe(ruler.current);
    return () => observer.disconnect();
  }, [holder, ruler]);
  return size;
}
