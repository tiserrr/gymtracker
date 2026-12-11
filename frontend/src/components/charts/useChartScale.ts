// Where a point goes on the chart: dates along x, values up y, and round y-axis ticks.
// Pure arithmetic, kept apart from the drawing so it is easy to test and to explain.
import { useMemo } from "react";

export interface Box {
  width: number;
  height: number;
  /** Room for the y-axis labels on the left and the date labels below. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ChartScale {
  x: (date: Date) => number;
  y: (value: number) => number;
  /** Round values for the gridlines and axis labels, lowest first. */
  ticks: number[];
}

/** A "nice" step near `raw`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(raw: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((step) => step >= raw)!;
}

/**
 * Round ticks that cover `low` to `high` in about `count` steps. A flat series (every value the
 * same, or a single point) gets a band around its value, so nothing divides by zero.
 */
export function niceTicks(low: number, high: number, count = 4): number[] {
  if (high === low) {
    const pad = Math.abs(low) > 0 ? Math.abs(low) * 0.1 : 1;
    return niceTicks(low - pad, high + pad, count);
  }
  const step = niceStep((high - low) / count);
  const first = Math.floor(low / step) * step;
  const ticks: number[] = [];
  // Rounded so float tails (0.1 + 0.2) never reach a label.
  for (let tick = first; tick <= high + step * 1e-9; tick += step) {
    ticks.push(Math.round(tick * 1000) / 1000);
  }
  if (ticks.at(-1)! < high) ticks.push(Math.round((ticks.at(-1)! + step) * 1000) / 1000);
  return ticks;
}

export function chartScale(points: { x: Date; y: number }[], box: Box): ChartScale {
  const values = points.length > 0 ? points.map((p) => p.y) : [0];
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const bottom = ticks[0]!;
  const top = ticks.at(-1)!;
  const times = points.length > 0 ? points.map((p) => p.x.getTime()) : [0];
  const first = Math.min(...times);
  const last = Math.max(...times);
  const plotWidth = box.width - box.left - box.right;
  const plotHeight = box.height - box.top - box.bottom;
  return {
    // One point (or all on one day) sits in the middle.
    x: (date) =>
      last === first
        ? box.left + plotWidth / 2
        : box.left + ((date.getTime() - first) / (last - first)) * plotWidth,
    y: (value) => box.top + (1 - (value - bottom) / (top - bottom)) * plotHeight,
    ticks,
  };
}

export function useChartScale(points: { x: Date; y: number }[], box: Box): ChartScale {
  const { width, height, left, right, top, bottom } = box;
  return useMemo(
    () => chartScale(points, { width, height, left, right, top, bottom }),
    [points, width, height, left, right, top, bottom],
  );
}
