import { t } from "i18next";

import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import { historyWhen, revisionSubject } from "./format";
import type { PlanDocument } from "./ops";

const plan: PlanDocument = {
  name: "Invented plan",
  notes: "",
  schedule: "weekdays",
  workouts: [
    {
      id: "w-a",
      name: "Day A",
      notes: "",
      weekday: 0,
      sections: [
        {
          id: "s-a",
          name: null,
          items: [
            exerciseItem("i-squat", "barbell_squat", [repsSet("p1", 90), repsSet("p2", 90)]),
            exerciseItem("i-row", "row", [repsSet("p3", 90)]),
          ],
        },
      ],
    },
    { id: "w-b", name: "Day B", notes: "", weekday: 2, sections: [] },
  ],
};
const nameOf = (slug: string) => ({ barbell_squat: "Barbell Squat", row: "Row" })[slug] ?? slug;

test("one exercise (or its sets) names the exercise and its workout", () => {
  expect(revisionSubject(t, plan, ["p1", "p2"], nameOf)).toBe("Barbell Squat in Day A");
  expect(revisionSubject(t, plan, ["i-squat"], nameOf)).toBe("Barbell Squat in Day A");
});

test("several things in one workout name the workout", () => {
  expect(revisionSubject(t, plan, ["p1", "p3"], nameOf)).toBe("Day A");
  expect(revisionSubject(t, plan, ["w-b"], nameOf)).toBe("Day B");
});

test("more than one workout, the plan itself, or nothing found: the plan", () => {
  expect(revisionSubject(t, plan, ["p1", "w-b"], nameOf)).toBe("the plan");
  expect(revisionSubject(t, plan, ["gone"], nameOf)).toBe("the plan");
  expect(revisionSubject(t, plan, [], nameOf)).toBe("the plan");
});

test("only the plan's own fields: the plan's settings", () => {
  expect(revisionSubject(t, plan, ["plan"], nameOf)).toBe("the plan's settings");
  expect(revisionSubject(t, plan, ["plan", "w-a"], nameOf)).toBe("the plan");
});

test("history says when: the time today and yesterday, then the day", () => {
  const now = Date.parse("2026-12-16T15:00:00Z");
  const when = (iso: string) => historyWhen(t, iso, "en", "UTC", now);
  expect(when("2026-12-16T13:00:00Z")).toBe("Today, 13:00");
  expect(when("2026-12-16T14:59:00Z")).toBe("Today, 14:59");
  expect(when("2026-12-15T23:00:00Z")).toBe("Yesterday, 23:00");
  expect(when("2026-12-09T10:00:00Z")).toBe("9 Dec");
  expect(when("2025-11-16T10:00:00Z")).toBe("16 Nov 2025");
  expect(when("2026-09-28T10:00:00Z")).toBe("28 Sep");
});
