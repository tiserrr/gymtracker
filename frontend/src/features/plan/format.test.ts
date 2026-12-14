import { t } from "i18next";

import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import { revisionSubject } from "./format";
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
  expect(revisionSubject(t, plan, ["plan"], nameOf)).toBe("the plan");
  expect(revisionSubject(t, plan, ["gone"], nameOf)).toBe("the plan");
  expect(revisionSubject(t, plan, [], nameOf)).toBe("the plan");
});
