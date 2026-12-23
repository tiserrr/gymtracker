// The words of the week page: "Week 12. 14 to 20 December", "Monday, done. 62 min".
import { expect, test } from "vitest";

import i18n from "../../i18n";
import { todayAnswer, weekWorkout } from "../../test/todayFixtures";
import { dayStates, dayWords, weekRange, weekWords } from "./weekWords";

const t = i18n.t.bind(i18n);

test("the week is Monday to Sunday, the month written once unless it changes", () => {
  expect(weekRange(t, "2026-12-16", "en")).toBe("14 to 20 December");
  expect(weekRange(t, "2026-12-20", "en")).toBe("14 to 20 December");
  expect(weekRange(t, "2026-12-31", "en")).toBe("28 December to 3 January");
});

test("the followed plan says its week, another plan how often it trains", () => {
  const plan = { is_active: true, followed_since: "2026-09-30T10:00:00Z", schedule: "weekdays", workouts: 3 };
  expect(weekWords(t, plan, "2026-12-16", "UTC", "en")).toBe("Week 12. 14 to 20 December");
  expect(weekWords(t, { ...plan, followed_since: null }, "2026-12-16", "UTC", "en")).toBe("14 to 20 December");
  expect(weekWords(t, { ...plan, is_active: false }, "2026-12-16", "UTC", "en")).toBe("3 workouts a week");
  expect(weekWords(t, { ...plan, is_active: false, schedule: "rotation" }, "2026-12-16", "UTC", "en")).toBe(
    "3 workouts",
  );
});

test("a day says its weekday, whether it is done or today, and its minutes", () => {
  const words = (day: Parameters<typeof dayWords>[1]) => dayWords(t, day, "en");
  expect(words({ weekday: 0, state: "done", seconds: 3720 })).toBe("Monday, done. 62 min");
  expect(words({ weekday: 2, state: "today", seconds: 3480 })).toBe("Wednesday, today. 58 min");
  expect(words({ weekday: 4, state: "upcoming", seconds: 2640 })).toBe("Friday. 44 min");
  // Earlier in the week and still to do: only its day. Never "missed".
  expect(words({ weekday: 0, state: "waiting", seconds: 3720 })).toBe("Monday. 62 min");
  expect(dayWords(t, { weekday: 0, state: "done", seconds: 3720 }, "en", true)).toBe(
    "Monday, done. About 62 minutes",
  );
});

test("a rotation has no weekday, and a workout with nothing in it no minutes", () => {
  expect(dayWords(t, { weekday: null, state: "done", seconds: 3720 }, "en")).toBe("Done. 62 min");
  expect(dayWords(t, { weekday: null, state: undefined, seconds: 3720 }, "en")).toBe("62 min");
  expect(dayWords(t, { weekday: 4, state: undefined, seconds: 0 }, "en")).toBe("Friday");
  expect(dayWords(t, { weekday: null, state: undefined, seconds: 0 }, "en")).toBe("");
});

test("Today's states count only for the plan they are about", () => {
  const today = todayAnswer({ plan_id: "p-1", week: [weekWorkout("w-a", "Day A", "done")] });
  expect(dayStates(today, "p-1").get("w-a")).toBe("done");
  expect(dayStates(today, "p-2").size).toBe(0);
  expect(dayStates(undefined, "p-1").size).toBe(0);
});
