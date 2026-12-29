import type { Today } from "../../api/queries";
import i18n from "../../i18n";
import { dayName, weekdayName, weekLine } from "./weekLine";

const t = i18n.t;
type WeekWorkout = Today["week"][number];

const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

function day(
  workout_id: string,
  weekday: number | null,
  state: WeekWorkout["state"],
  done_on: string | null = null,
): WeekWorkout {
  return { workout_id, name: `Day ${workout_id}`, weekday, predicted_s: 3600, state, done_on };
}

function today(parts: Partial<Today>): Today {
  return {
    plan_id: PLAN_ID,
    workouts: [],
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
    unseen_agent_changes: [],
    ...parts,
  };
}

// The week of Monday 14 December 2026: Day A Monday, Day B Wednesday, Day C Friday.

test("one done and the next on its day", () => {
  const answer = today({
    workouts: [{ workout_id: "B", name: "Day B", predicted_s: 3600, reason: "weekday" }],
    week: [day("A", 0, "done", "2026-12-14"), day("B", 2, "today"), day("C", 4, "upcoming")],
    next: { workout_id: "C", date: "2026-12-18" },
    done_this_week: 1,
  });

  expect(weekLine(t, answer, "en")).toBe("Day A done. Day C is Friday.");
});

test("two done, nothing offered: the next is the title, so only what is done", () => {
  const answer = today({
    week: [
      day("A", 0, "done", "2026-12-14"),
      day("B", 2, "done", "2026-12-16"),
      day("C", 4, "upcoming"),
    ],
    next: { workout_id: "C", date: "2026-12-18" },
    done_this_week: 2,
  });

  expect(weekLine(t, answer, "en")).toBe("Day A and Day B done.");
});

test("three done are listed with commas and a last 'and'", () => {
  const answer = today({
    week: [
      day("A", 0, "done", "2026-12-14"),
      day("B", 2, "done", "2026-12-16"),
      day("C", 4, "done", "2026-12-17"),
    ],
    next: { workout_id: "A", date: "2026-12-21" },
    done_this_week: 3,
  });

  expect(weekLine(t, answer, "en")).toBe("Day A, Day B and Day C done.");
});

test("a waiting workout offered: what comes next (ready when you are is in the subtitle)", () => {
  const answer = today({
    workouts: [{ workout_id: "B", name: "Day B", predicted_s: 3600, reason: "waiting" }],
    week: [day("A", 0, "open"), day("B", 2, "waiting"), day("C", 4, "upcoming")],
    next: { workout_id: "C", date: "2026-12-18" },
  });

  expect(weekLine(t, answer, "en")).toBe("Day C is Friday.");
});

test("while resuming, what comes next is said even with nothing offered", () => {
  const answer = today({
    week: [day("A", 0, "done", "2026-12-14"), day("B", 2, "done", "2026-12-16"), day("C", 4, "upcoming")],
    next: { workout_id: "C", date: "2026-12-18" },
    done_this_week: 2,
  });

  expect(weekLine(t, answer, "en", true)).toBe("Day A and Day B done. Day C is Friday.");
  expect(weekLine(t, answer, "en")).toBe("Day A and Day B done.");
});

test("a plan without weekdays counts the week's workouts", () => {
  const rotation = (done: number) =>
    today({
      workouts: [{ workout_id: "A", name: "Day A", predicted_s: 3600, reason: "next_in_rotation" }],
      week: [day("A", null, "open"), day("B", null, "open")],
      done_this_week: done,
    });

  expect(weekLine(t, rotation(2), "en")).toBe("2 workouts this week");
  expect(weekLine(t, rotation(1), "en")).toBe("1 workout this week");
  expect(weekLine(t, rotation(0), "en")).toBeNull();
});

test("nothing to say gives no line", () => {
  // Monday, today's own workout, nothing done yet, and no next workout known.
  const answer = today({
    workouts: [{ workout_id: "A", name: "Day A", predicted_s: 3600, reason: "weekday" }],
    week: [day("A", 0, "today")],
    next: { workout_id: "gone", date: "2026-12-21" },
  });

  expect(weekLine(t, answer, "en")).toBeNull();
  expect(weekLine(t, { ...answer, next: { workout_id: "A", date: null } }, "en")).toBeNull();
  expect(weekLine(t, today({ plan_id: null, done_this_week: 3 }), "en")).toBeNull();
});

test("day names follow the locale and ignore the device's time zone", () => {
  expect(dayName("2026-12-14", "en")).toBe("Monday");
  expect(dayName("2026-12-20", "en")).toBe("Sunday");
  expect(weekdayName(0, "en")).toBe("Monday");
  expect(weekdayName(4, "en")).toBe("Friday");
  expect(weekdayName(6, "uk")).toBe("неділя");
});
