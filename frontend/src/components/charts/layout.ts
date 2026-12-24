// Where a chart's words go, so that they never overlap: dates under a line, labels under columns,
// values above them, plates beside a line. Pure arithmetic. A chart is drawn before the browser
// can measure its text, so widths are estimated, a little on the wide side.

export interface PlacedText {
  text: string;
  x: number;
  anchor: "start" | "middle" | "end";
}

interface Room {
  /** Where the drawing starts, after the axis. */
  left: number;
  /** The whole width of the chart, which is also where the drawing ends. */
  width: number;
  /** The text size in px. */
  em: number;
}

const NARROW = /[\s.,:]/;
const WIDE = /[%MWmwЖМШЩЮжмшщю]/;

/** About how wide a text is, in px, in the system fonts. */
export function textWidth(text: string, em: number): number {
  const ems = [...text].map((c) => (NARROW.test(c) ? 0.3 : WIDE.test(c) ? 0.9 : 0.62));
  return ems.reduce((sum, w) => sum + w, 0) * em;
}

/** The height of one line of text. */
export function lineHeight(em: number): number {
  return em * 1.3;
}

/**
 * The first and the last label at the two ends. When large text leaves no room, the first one
 * moves left, under the axis; when that is not enough only the last one is written.
 */
export function endLabels(first: string, last: string, { left, width, em }: Room): PlacedText[] {
  const latest = width - textWidth(last, em) - em - textWidth(first, em);
  const end: PlacedText = { text: last, x: width, anchor: "end" };
  if (latest < 0) return [end];
  return [{ text: first, x: Math.min(left, latest), anchor: "start" }, end];
}

/** A label under every column when all of them fit, otherwise under the first and the last. */
export function columnLabels(labels: string[], room: Room): PlacedText[] {
  const slot = (room.width - room.left) / labels.length;
  const fits = labels.every((label) => textWidth(label, room.em) + room.em / 2 <= slot);
  if (!fits && labels.length > 1) return endLabels(labels[0]!, labels.at(-1)!, room);
  return labels.map((text, i) => ({ text, x: room.left + (i + 0.5) * slot, anchor: "middle" }));
}

/**
 * How wide columns `slot` px apart are drawn, at most `widest`, and the target lines across them.
 * Years of workouts leave no room for gaps: then the columns touch, as one shape, and nothing gets
 * thinner than a pixel.
 */
export function columnWidths(slot: number, widest: number) {
  const column = Math.max(1, slot < 3 ? slot : Math.min(widest, slot * 0.62));
  // Wider than its column where there is room, but never into the next one's place.
  const target = Math.max(column, Math.min(column + 8, slot - 2));
  // The cut around the line, a pixel more on both sides, with the same limit.
  const clear = Math.max(target, Math.min(target + 2, slot));
  return { column, target, clear };
}

/** The columns whose value is printed: the (first) highest one and the last one. */
export function printedValues(values: number[]): number[] {
  const highest = Math.max(...values);
  const last = values.length - 1;
  return highest > 0 ? [...new Set([values.indexOf(highest), last])] : [last];
}

interface TwoValues {
  /** How far apart the two columns are, and how much lower the second one ends. */
  gap: number;
  drop: number;
  widths: [number, number];
  em: number;
}

/** How far the highest value has to move up to stand clear of the last one beside it. */
export function liftOver({ gap, drop, widths, em }: TwoValues): number {
  const apart = gap >= (widths[0] + widths[1]) / 2;
  return apart ? 0 : Math.max(0, lineHeight(em) - drop);
}

/** How far a text around `x` lies over the column before it, which ends at `before`; in px. */
export function overlap({ x, width, before }: { x: number; width: number; before: number }): number {
  return Math.max(0, before - (x - width / 2));
}

/**
 * Which levels have room for their plate and weight, given their heights in px and the room one
 * needs. The highest is the plate being worked for, so it comes first; the others follow down.
 */
export function spacedLevels(heights: number[], room: number): boolean[] {
  const shown = heights.map(() => false);
  let next = -Infinity;
  const downwards = heights.map((height, i) => ({ height, i })).sort((a, b) => a.height - b.height);
  for (const { height, i } of downwards) {
    if (height < next) continue;
    shown[i] = true;
    next = height + room;
  }
  return shown;
}
