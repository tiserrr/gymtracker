import { formatDayMonth, formatShortDay, severalYears } from "./dates";

test.each(["en", "en-US", "en-GB"])("in %s a day reads day first: 9 December", (locale) => {
  expect(formatDayMonth(new Date("2026-12-09T00:00:00Z"), locale)).toBe("9 December");
});

test("other languages keep their own order", () => {
  expect(formatDayMonth(new Date("2026-12-09T00:00:00Z"), "uk")).toBe("9 грудня");
});

test("a day in a sentence takes its year when asked", () => {
  expect(formatDayMonth(new Date("2026-12-09T00:00:00Z"), "en", true)).toBe("9 December 2026");
});

test("a short day reads as in the design: 28 Sep, never Sept", () => {
  const day = new Date("2026-09-28T00:00:00Z");
  expect(formatShortDay(day, "en")).toBe("28 Sep");
  expect(formatShortDay(day, "en-GB", true)).toBe("28 Sep 2026");
  expect(formatShortDay(day, "uk")).toBe("28 вер.");
});

test("several years, or one", () => {
  const [a, b, c] = ["2025-12-30", "2026-01-02", "2026-12-31"].map((d) => new Date(`${d}T00:00:00Z`));
  expect(severalYears([a!, b!])).toBe(true);
  expect(severalYears([b!, c!])).toBe(false);
  expect(severalYears([])).toBe(false);
});
