// Invented data for the Today screen: the answers of /today, /progress/board and a prepared
// workout with a warm-up, a superset and a lift with history.
import type { components } from "../api/schema";
import { exerciseItem, exerciseSummary, prepared, preparedItem, repsSet } from "./workoutFixtures";

type Schemas = components["schemas"];
export type Today = Schemas["Today"];
export type Board = Schemas["Board"];
type WeekWorkout = Today["week"][number];

export const PLAN_ID = "00000000-0000-4000-8000-0000000000b1";

export const weekWorkout = (
  id: string,
  name: string,
  state: WeekWorkout["state"],
  extra: Partial<WeekWorkout> = {},
): WeekWorkout => ({
  workout_id: id,
  name,
  weekday: 2,
  predicted_s: 3480,
  state,
  done_on: null,
  ...extra,
});

export function todayAnswer(parts: Partial<Today> = {}): Today {
  return {
    plan_id: PLAN_ID,
    workouts: [{ workout_id: "w-b", name: "Day B", predicted_s: 3480, reason: "weekday" }],
    week: [
      weekWorkout("w-a", "Day A", "done", { weekday: 0, done_on: "2026-12-14" }),
      weekWorkout("w-b", "Day B", "today"),
      weekWorkout("w-c", "Day C", "upcoming", { weekday: 4, predicted_s: 2640 }),
    ],
    next: { workout_id: "w-c", date: "2026-12-18" },
    done_this_week: 1,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
    unseen_agent_changes: [],
    ...parts,
  };
}

const lift = (slug: string, name: string, next: string, now: string, toGo: string) => ({
  family: "weight" as const,
  slug,
  name,
  next,
  now,
  to_go: toGo,
  fraction: 0.5,
});

const stack = (n: number) => ({
  session_id: `00000000-0000-4000-8000-00000000010${n}`,
  date: `2026-12-0${n}`,
  workout_name: `Day ${"ABCABC"[n - 1]}`,
  blocks: Array.from({ length: n }, (_, i) => i === 0),
});

export function boardAnswer(parts: Partial<Board> = {}): Board {
  return {
    goal: lift("romanian_deadlift", "Romanian deadlift", "80", "75", "5"),
    nearly: [
      lift("one_arm_row", "Dumbbell row", "25", "24", "1"),
      lift("cable_row", "Cable row", "50", "47.5", "2.5"),
    ],
    stacks: [1, 2, 3, 4, 5, 6].map(stack),
    plates: [
      { family: "weight", slug: "leg_press", name: "Leg press", value: "130", won_on: "2026-12-14" },
      { family: "workouts", slug: null, name: null, value: "1", won_on: "2026-12-07" },
      { family: "lifted", slug: null, name: null, value: "50", won_on: "2026-12-07" },
    ],
    plates_total: 22,
    ...parts,
  };
}

const last = (sets: [string | null, number | null, number?][]) => ({
  date: "2026-12-09",
  sets: sets.map(([kg, reps, duration_s], set_index) => ({
    set_index,
    kg,
    reps,
    duration_s: duration_s ?? null,
    distance_m: null,
    side: null,
    pain: null,
  })),
});

/** Warm-up of six moves, a lift with history, a superset, and a timed set. */
export function dayB(notes = "Back of the legs and shoulders.\nSecond line.") {
  const moves = [1, 2, 3, 4, 5, 6];
  const rdl = exerciseItem("i-rdl", "romanian_deadlift", [
    repsSet("p1", 90),
    repsSet("p2", 90),
    repsSet("p3", 90),
  ]);
  const superset = {
    type: "group" as const,
    id: "g-1",
    kind: "superset" as const,
    rounds: 2,
    rest_after_round_s: 60,
    notes: "",
    members: ["face_pull", "lateral_raise"].map((slug, i) => ({
      id: `m-${i}`,
      exercise: slug,
      target: { kind: "reps" as const, min: 12, max: 15 },
      weight_kg: i === 0 ? "20.000" : "8.000",
      side: null,
      cues: "",
      notes: "",
    })),
  };
  const plank = exerciseItem("i-plank", "side_plank", [
    repsSet("t1", 30, { target: { kind: "time", min_s: 35, max_s: 40 }, weight_kg: null }),
  ]);
  const move = (n: number) =>
    exerciseItem(`w${n}`, `move_${n}`, [
      repsSet(`w${n}-1`, 0, { target: { kind: "time", min_s: 30, max_s: 30 }, weight_kg: null }),
    ]);

  const workout = prepared(
    [rdl, superset, plank],
    [
      ...moves.map((n) => preparedItem(`w${n}`, `move_${n}`, `Move ${n}`)),
      preparedItem("i-rdl", "romanian_deadlift", "Romanian deadlift", {
        last: last([
          ["75.000", 7],
          ["70.000", 8],
        ]),
        suggestion: {
          reason: "increase",
          sets: [
            { kg: "65.000", reps: 8 },
            { kg: "70.000", reps: 8 },
            { kg: "75.000", reps: 8 },
          ],
        },
      }),
      preparedItem("m-0", "face_pull", "Face pull"),
      preparedItem("m-1", "lateral_raise", "Lateral raise"),
      preparedItem("i-plank", "side_plank", "Side plank", {
        exercise: exerciseSummary("side_plank", "Side plank", "time"),
        last: last([[null, null, 35]]),
      }),
    ],
  );
  const session = workout.session_template.workout;
  session.id = "w-b";
  session.name = "Day B";
  session.notes = notes;
  session.sections = [
    { id: "s-warm", name: "Warm-up", items: moves.map(move) },
    { id: "s-main", name: "Main", items: [rdl, superset, plank] },
  ];
  workout.prediction.by_section = { "s-warm": 480, "s-main": 3000 };
  return workout;
}
