import type { Today } from "../api/queries";
import { readToday } from "./upgrade";

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

test("a Today answer kept by an older version gets an empty week", () => {
  const old = {
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "A", name: "Day A", predicted_s: 3600, reason: "weekday" }],
    active_session_id: null,
  };

  expect(readToday(old)).toEqual({ ...old, week: [], next: null, done_this_week: 0 });
});

test("a Today answer kept by this version is read as it is", () => {
  const current: Today = {
    plan_id: PLAN_ID,
    workouts: [],
    week: [
      {
        workout_id: "A",
        name: "Day A",
        weekday: 0,
        predicted_s: 3600,
        state: "done",
        done_on: "2026-12-14",
      },
    ],
    next: { workout_id: "A", date: "2026-12-21" },
    done_this_week: 1,
    active_session_id: null,
  };

  expect(readToday(current)).toEqual(current);
});
