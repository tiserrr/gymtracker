import {
  columnLabels,
  columnWidths,
  endLabels,
  liftOver,
  overlap,
  printedValues,
  spacedLevels,
  textWidth,
} from "./layout";

const WIDE = { left: 44, width: 350, em: 13 };

/** The left and right edge of a placed text. */
function edges({ text, x, anchor }: ReturnType<typeof endLabels>[number], em: number) {
  const w = textWidth(text, em);
  const start = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
  return [start, start + w] as const;
}

test("the first and the last date stand at the ends", () => {
  expect(endLabels("28 Sep", "14 Dec", WIDE)).toEqual([
    { text: "28 Sep", x: 44, anchor: "start" },
    { text: "14 Dec", x: 350, anchor: "end" },
  ]);
});

test("large dates move the first one left, so they never overlap", () => {
  const large = { left: 80, width: 350, em: 26 };
  const [first, last] = endLabels("28 Sep 25", "14 Dec 26", large);
  expect(edges(first!, 26)[1]).toBeLessThan(edges(last!, 26)[0]);
  expect(edges(first!, 26)[0]).toBeGreaterThanOrEqual(0);
});

test("with no room for two dates only the last one is left", () => {
  expect(endLabels("28 September", "14 December", { left: 80, width: 200, em: 26 })).toEqual([
    { text: "14 December", x: 200, anchor: "end" },
  ]);
});

test("columns are all labelled when every label fits its place", () => {
  const labels = columnLabels(["Sep", "Oct", "Nov", "Dec"], { left: 0, width: 300, em: 13 });
  expect(labels.map((l) => l.x)).toEqual([37.5, 112.5, 187.5, 262.5]);
  expect(labels.every((l) => l.anchor === "middle")).toBe(true);
});

test("otherwise only the first and the last column are labelled", () => {
  const weeks = Array.from({ length: 12 }, (_, i) => `${i + 10} Nov`);
  expect(columnLabels(weeks, { left: 0, width: 246, em: 13 }).map((l) => l.text)).toEqual([
    "10 Nov",
    "21 Nov",
  ]);
});

test("one column keeps its label whatever the room", () => {
  expect(columnLabels(["A long label"], { left: 0, width: 40, em: 13 })).toEqual([
    { text: "A long label", x: 20, anchor: "middle" },
  ]);
});

test("columns and their target lines keep a width however many there are", () => {
  expect(columnWidths(75, 24)).toEqual({ column: 24, target: 32, clear: 34 });
  // Side by side the target line stays out of the next column's place.
  const { column, target, clear } = columnWidths(10, 16);
  expect(column).toBeCloseTo(6.2);
  expect(target).toBe(8);
  expect(clear).toBe(10);
  // No room for gaps: the columns touch, and the target is as wide as its column.
  expect(columnWidths(2, 16)).toEqual({ column: 2, target: 2, clear: 2 });
  expect(columnWidths(0.4, 16)).toEqual({ column: 1, target: 1, clear: 1 });
});

test("the first highest value and the last one are printed", () => {
  expect(printedValues([1, 10, 6, 10, 5])).toEqual([1, 4]);
  expect(printedValues([1, 3])).toEqual([1]);
  expect(printedValues([0, 0])).toEqual([1]); // no highest column to speak of
});

test("two printed values that would touch: the higher one is lifted a line", () => {
  const near = { gap: 20, drop: 3, widths: [28, 28] as [number, number], em: 13 };
  expect(liftOver(near)).toBeCloseTo(13 * 1.3 - 3);
  expect(liftOver({ ...near, drop: 40 })).toBe(0);
  expect(liftOver({ ...near, gap: 80 })).toBe(0);
});

test("levels closer than a small plate give way to the highest", () => {
  // Heights from the top: 20 is the highest level.
  expect(spacedLevels([100, 20, 40, 60], 30)).toEqual([true, true, false, true]);
});

test("a text is as wide as its letters: points are narrow, percent signs and M wide", () => {
  expect(textWidth("11.1", 10)).toBeLessThan(textWidth("1111", 10));
  expect(textWidth("10%", 10)).toBeGreaterThan(textWidth("100", 10));
});

test("letters under narrow columns are left out before they run together", () => {
  const days = Array.from({ length: 32 }, (_, i) => "ABC"[i % 3]!);
  expect(columnLabels(days, { left: 34, width: 840, em: 13 })).toHaveLength(32);
  expect(columnLabels(days, { left: 34, width: 350, em: 13 }).map((l) => l.text)).toEqual(["A", "B"]);
});

test("how far a printed value lies over the column before it", () => {
  // The column before ends at 100; a text 30 wide around 120 starts at 105.
  expect(overlap({ x: 120, width: 30, before: 100 })).toBe(0);
  expect(overlap({ x: 110, width: 30, before: 100 })).toBe(5);
});
