// Where a point goes on the chart: dates along x, values up y, and round y-axis ticks.
// Pure arithmetic, kept apart from the drawing so it is easy to test and to explain.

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
  /** Round values for the grid lines and axis labels, lowest first; none when levels are drawn. */
  ticks: number[];
}

export interface RangeOptions {
  /** Heights with a line of their own (plates); they take the place of the round ticks. */
  levels?: number[];
  /** Puts 0 into the range. */
  zero?: boolean;
}

// Dividing decimals leaves float tails (0.3 / 0.1 is 2.9999999999999996); this much is not a step.
const TAIL = 1e-9;

/** A "nice" step near `raw`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(raw: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((step) => step >= raw * (1 - TAIL))!;
}

/** Room around equal values, so nothing divides by zero. */
function bandAround(value: number): number {
  return Math.abs(value) * 0.1 || 1;
}

/** Round ticks that cover `low` to `high` in about three steps, as drawn in the design. */
export function niceTicks(low: number, high: number): number[] {
  if (high === low) {
    // Zeros only: nothing below zero, because no value in the app can be there.
    return low === 0 ? niceTicks(0, 1) : niceTicks(low - bandAround(low), high + bandAround(high));
  }
  const step = niceStep((high - low) / 3);
  const first = Math.floor(low / step + TAIL);
  const last = Math.ceil(high / step - TAIL);
  // Rounded so float tails never reach a label; adding 0 turns a minus zero into zero.
  return Array.from(
    { length: last - first + 1 },
    (_, i) => Number(((first + i) * step).toPrecision(12)) + 0,
  );
}

/**
 * Ticks from 0 up to `high` in one of the measure's own `steps` (ascending), at most about three:
 * the last may lie under `high`. Minutes read in halves and quarters of an hour, not in 25s.
 */
export function steppedTicks(high: number, steps: number[]): number[] {
  const step = steps.find((s) => s >= high / 3) ?? steps.at(-1)!;
  return Array.from({ length: Math.floor(high / step) + 1 }, (_, i) => i * step);
}

/** The lowest and the highest value drawn, and the round ticks between them. */
function range(values: number[], { levels = [], zero = false }: RangeOptions) {
  const all = [...values, ...levels, ...(zero ? [0] : [])];
  const low = Math.min(...all);
  const high = Math.max(...all);
  if (levels.length === 0) {
    const ticks = niceTicks(low, high);
    return { bottom: ticks[0]!, top: ticks.at(-1)!, ticks };
  }
  // Levels stand where they are, so the range only gets a little air above and below.
  const pad = (high - low) * 0.1 || bandAround(low);
  return { bottom: low - pad, top: high + pad, ticks: [] };
}

/** `points` has at least one point. */
export function chartScale(
  points: { x: Date; y: number }[],
  box: Box,
  options: RangeOptions = {},
): ChartScale {
  const { bottom, top, ticks } = range(
    points.map((p) => p.y),
    options,
  );
  const times = points.map((p) => p.x.getTime());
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
