import { planWeek } from "./planWeek";

const WEDNESDAY_30_SEPTEMBER = "2026-09-30T10:00:00Z";

test("counts Mondays since the plan was followed, this week included", () => {
  expect(planWeek(WEDNESDAY_30_SEPTEMBER, "2026-12-16", "UTC")).toBe(12);
});

test("is 1 on the day it was followed, and for all of that week", () => {
  expect(planWeek(WEDNESDAY_30_SEPTEMBER, "2026-09-30", "UTC")).toBe(1);
  expect(planWeek(WEDNESDAY_30_SEPTEMBER, "2026-10-04", "UTC")).toBe(1);
  expect(planWeek(WEDNESDAY_30_SEPTEMBER, "2026-10-05", "UTC")).toBe(2);
});

test("takes the day in the user's zone: Sunday 23:30 there is Monday in UTC", () => {
  const sundayNight = "2026-10-05T03:30:00Z"; // Sunday 4 October, 23:30 in New York
  expect(planWeek(sundayNight, "2026-10-05", "America/New_York")).toBe(2);
  expect(planWeek(sundayNight, "2026-10-05", "UTC")).toBe(1);
});

test("takes the day in the user's zone: Monday 00:30 there is Sunday in UTC", () => {
  const mondayNight = "2026-10-04T21:30:00Z"; // Monday 5 October, 00:30 in Helsinki
  expect(planWeek(mondayNight, "2026-10-05", "Europe/Helsinki")).toBe(1);
  expect(planWeek(mondayNight, "2026-10-05", "UTC")).toBe(2);
});

test("a clock change in between does not lose a week", () => {
  // Followed on Monday 23 March; Europe changes its clocks on 29 March.
  expect(planWeek("2026-03-22T22:30:00Z", "2026-03-30", "Europe/Kyiv")).toBe(2);
  // And back on 25 October.
  expect(planWeek("2026-10-18T21:30:00Z", "2026-10-26", "Europe/Kyiv")).toBe(2);
});

test("says nothing for a plan that was never followed", () => {
  expect(planWeek(null, "2026-12-16", "UTC")).toBeNull();
});

test("never goes below week 1, for a device a little behind the server", () => {
  expect(planWeek("2026-10-05T00:10:00Z", "2026-10-04", "UTC")).toBe(1);
});
