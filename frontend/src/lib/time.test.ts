import { formatClock, roundedMinutes } from "./time";

test("rest clock shows minutes and two-digit seconds", () => {
  expect(formatClock(72)).toBe("1:12");
  expect(formatClock(5)).toBe("0:05");
  expect(formatClock(0)).toBe("0:00");
});

test("durations round to whole minutes, at least one", () => {
  expect(roundedMinutes(3720)).toBe(62);
  expect(roundedMinutes(20)).toBe(1);
  expect(roundedMinutes(0)).toBe(0);
});
