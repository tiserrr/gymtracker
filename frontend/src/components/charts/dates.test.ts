import { ME_KEY, getQueryClient } from "../../api/client";
import { fakeMe } from "../../test/render";
import { formatDayMonth, formatShortDay, notThisYear, severalYears } from "./dates";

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

// Both instants are the other side of New Year in UTC, and on a device in another zone.
test.each([
  ["Pacific/Auckland", "2026-12-31T20:00:00Z", { "2026-12-31": true, "2027-01-01": false }],
  ["America/New_York", "2027-01-01T02:00:00Z", { "2026-12-31": false, "2027-01-01": true }],
])("this year is the person's own, in %s", (timezone, instant, says) => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(instant) });
  getQueryClient().setQueryData(ME_KEY, { ...fakeMe, settings: { ...fakeMe.settings, timezone } });
  try {
    for (const [day, other] of Object.entries(says))
      expect(notThisYear(new Date(`${day}T00:00:00Z`))).toBe(other);
  } finally {
    vi.useRealTimers();
    getQueryClient().clear();
  }
});
