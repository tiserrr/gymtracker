import { formatDayMonth } from "./dates";

test.each(["en", "en-US", "en-GB"])("in %s a day reads day first: 9 December", (locale) => {
  expect(formatDayMonth(new Date("2026-12-09T00:00:00Z"), locale)).toBe("9 December");
});

test("other languages keep their own order", () => {
  expect(formatDayMonth(new Date("2026-12-09T00:00:00Z"), "uk")).toBe("9 грудня");
});
