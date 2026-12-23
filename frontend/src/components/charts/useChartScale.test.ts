import { chartScale, niceTicks, steppedTicks } from "./useChartScale";

const BOX = { width: 350, height: 228, left: 44, right: 14, top: 12, bottom: 32 };
const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const FLOOR = BOX.height - BOX.bottom;

test("round ticks cover the values, as in the design", () => {
  expect(niceTicks(54, 67.8)).toEqual([50, 55, 60, 65, 70]);
  expect(niceTicks(-2.5, 19.4)).toEqual([-10, 0, 10, 20]);
});

test("ticks have no float tails and no minus zero", () => {
  expect(niceTicks(0.1, 0.4)).toEqual([0.1, 0.2, 0.3, 0.4]);
  for (const tick of niceTicks(-0.3, 0.3)) expect(Object.is(tick, -0)).toBe(false);
});

test("ticks of a very small range stay apart", () => {
  expect(niceTicks(0, 0.0001)).toEqual([0, 0.00005, 0.0001]);
  expect(niceTicks(0.001, 0.002)).toEqual([0.001, 0.0015, 0.002]);
});

test("equal values get a band around them", () => {
  const ticks = niceTicks(60, 60);
  expect(ticks[0]).toBeLessThan(60);
  expect(ticks.at(-1)).toBeGreaterThan(60);
});

test("nothing but zeros stands on zero", () => {
  expect(niceTicks(0, 0)[0]).toBe(0);
  expect(niceTicks(0, 0).at(-1)).toBeGreaterThan(0);
});

test("the range includes every point, negative ones too", () => {
  const scale = chartScale([{ x: day(1), y: -12 }, { x: day(8), y: 3 }], BOX);
  expect(scale.y(-12)).toBeLessThanOrEqual(FLOOR);
  expect(scale.y(3)).toBeGreaterThanOrEqual(BOX.top);
  expect(scale.ticks[0]).toBeLessThanOrEqual(-12);
});

test("zero is in the range only when asked for", () => {
  const points = [{ x: day(1), y: 50 }, { x: day(8), y: 60 }];
  expect(chartScale(points, BOX).ticks[0]).toBe(50);
  expect(chartScale(points, BOX, { zero: true }).ticks[0]).toBe(0);
  const falling = [{ x: day(1), y: -4 }, { x: day(8), y: -9 }];
  expect(chartScale(falling, BOX, { zero: true }).ticks.at(-1)).toBe(0);
});

test("levels replace the round ticks and are inside the range", () => {
  const scale = chartScale([{ x: day(1), y: 18 }, { x: day(8), y: 24 }], BOX, { levels: [25, 20] });
  expect(scale.ticks).toEqual([]);
  expect(scale.y(25)).toBeGreaterThan(BOX.top);
  expect(scale.y(18)).toBeLessThan(FLOOR);
});

test("one level at the only value does not divide by zero", () => {
  const scale = chartScale([{ x: day(1), y: 20 }], BOX, { levels: [20] });
  expect(scale.y(20)).toBeCloseTo((BOX.top + FLOOR) / 2);
  expect(chartScale([{ x: day(1), y: 0 }], BOX, { levels: [0] }).y(0)).toBeCloseTo((BOX.top + FLOOR) / 2);
});

test("x follows the real dates, one day sits in the middle", () => {
  const scale = chartScale([{ x: day(1), y: 1 }, { x: day(3), y: 2 }, { x: day(11), y: 3 }], BOX);
  expect(scale.x(day(1))).toBe(44);
  expect(scale.x(day(3))).toBeCloseTo(44 + 0.2 * 292);
  expect(scale.x(day(11))).toBe(336);
  expect(chartScale([{ x: day(5), y: 1 }], BOX).x(day(5))).toBe(190);
});

const MINUTES = [5, 10, 15, 30, 60, 120, 240];

test.each([
  [69, [0, 30, 60]],
  [45, [0, 15, 30, 45]],
  [130, [0, 60, 120]],
  [3, [0]],
  [0, [0]],
  [1000, [0, 240, 480, 720, 960]],
])("steps that suit the measure, up to %i", (high, ticks) => {
  expect(steppedTicks(high, MINUTES)).toEqual(ticks);
});
