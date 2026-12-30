// Invented workouts for the workout logging tests. Built the way `POST /workouts/prepare`
// answers, so the reducer and the screens are tested against the real response shape.
import type { components } from "../api/schema";
import { fromPrepared } from "../features/workout/exerciseList";
import type { WorkoutEvent } from "../features/workout/workoutMachine";
import { readableSlug } from "../features/today/workoutList";

type Schemas = components["schemas"];
export type PreparedWorkout = Schemas["PreparedWorkout"];
type PreparedItem = Schemas["PreparedItem"];
type ExerciseItem = Schemas["ExerciseItem-Output"];
type GroupItem = Schemas["GroupItem-Output"];
type SetPrescription = Schemas["SetPrescription-Output"];

export function exerciseSummary(slug: string, name: string, measure = "weight_reps") {
  return {
    slug,
    name,
    measure,
    body_areas: [],
    body_region: "upper",
    category: "strength",
    equipment: "barbell",
    images: [],
    is_custom: false,
    is_unilateral: false,
    pattern: "push",
    primary_muscles: [],
    secondary_muscles: [],
    source: "seed",
  };
}

/** A substitute as the prepared workout lists it: an exercise and why it suits (or null). */
export function substitute(
  slug: string,
  name: string,
  reason: string | null = null,
  measure = "weight_reps",
) {
  return { ...exerciseSummary(slug, name, measure), reason, held: null };
}

export function repsSet(id: string, rest_s: number, extra: Partial<SetPrescription> = {}) {
  return {
    id,
    rest_s,
    side: null,
    target: { kind: "reps" as const, min: 8, max: 10 },
    weight_kg: "50.000",
    ...extra,
  } satisfies SetPrescription;
}

export function exerciseItem(
  id: string,
  exercise: string,
  sets: SetPrescription[],
  extra: Partial<ExerciseItem> = {},
): ExerciseItem {
  return {
    type: "exercise",
    id,
    exercise,
    sets,
    cues: "",
    notes: "",
    ...extra,
  };
}

export function preparedItem(
  item_id: string,
  slug: string,
  name: string,
  extra: Partial<PreparedItem> = {},
): PreparedItem {
  return {
    item_id,
    group_id: null,
    exercise: exerciseSummary(slug, name),
    substitutes: [],
    last: null,
    // The server sends the plan's figures here when there is no history; tests that depend on
    // that pass them (see the "server's plan echo" prefill test).
    suggestion: { reason: "no_history", sets: [] },
    warmups: [],
    step_kg: "2.500",
    marks: null,
    substitute_marks: {},
    ...extra,
  };
}

/** A workout with the given items in one section, prepared with the given item answers. */
export function prepared(
  items: (ExerciseItem | GroupItem)[],
  preparedItems: PreparedItem[],
  extra: Partial<PreparedWorkout> = {},
): PreparedWorkout {
  return {
    session_template: {
      plan_revision_id: "00000000-0000-4000-8000-0000000000aa",
      workout: {
        id: "w-a",
        name: "Day A",
        notes: "",
        weekday: 0,
        sections: [{ id: "s-main", name: "Main", items }],
      },
    },
    items: preparedItems,
    prediction: { total_s: 1800, by_item: {}, by_section: {} },
    deload_week: false,
    totals: { workouts: 0, sets: 0, volume_kg: "0" },
    stacks: [],
    pace: { seconds_per_rep: 3, setup_s: 60 },
    ...extra,
  };
}

/** An exercise as the phone's list of all exercises has it; never done unless `extra` says so. */
export function listedExercise(
  slug: string,
  name: string,
  extra: Partial<Schemas["ListedExercise"]> = {},
): Schemas["ListedExercise"] {
  return {
    slug,
    name,
    aliases: [],
    equipment: "barbell",
    measure: "weight_reps",
    is_unilateral: false,
    primary_muscles: [],
    secondary_muscles: [],
    images: [],
    is_custom: false,
    step_kg: "2.500",
    pace: null,
    done: null,
    ...extra,
  };
}

/** Bench press: 3 sets of 8-10 at 50 kg, 90 s rest; last time 50 kg x 10, 9, 8. */
export function benchWorkout(extra: Partial<PreparedItem> = {}): PreparedWorkout {
  return prepared(
    [
      exerciseItem("i-bench", "bench_press", [
        repsSet("p1", 90),
        repsSet("p2", 90),
        repsSet("p3", 90),
      ]),
    ],
    [
      preparedItem("i-bench", "bench_press", "Bench press", {
        last: {
          date: "2026-12-07",
          sets: [10, 9, 8].map((reps, set_index) => ({
            set_index,
            kg: "50.000",
            reps,
            side: null,
            duration_s: null,
            distance_m: null,
            pain: null,
          })),
        },
        suggestion: {
          reason: "increase",
          sets: [
            { kg: "52.500", reps: 8 },
            { kg: "52.500", reps: 8 },
            { kg: "52.500", reps: 8 },
          ],
        },
        ...extra,
      }),
    ],
  );
}

/** A superset of face pull (`m-a`) and lateral raise (`m-b`), 60 s of rest after each round. */
export function supersetWorkout(
  rounds = 3,
  { after = [], ...extra }: Partial<PreparedWorkout> & { after?: ExerciseItem[] } = {},
): PreparedWorkout {
  const member = (id: string, exercise: string) => ({
    id,
    exercise,
    cues: "",
    side: null,
    target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg: "20.000",
  });
  const group: GroupItem = {
    type: "group",
    id: "g-1",
    kind: "superset",
    rounds,
    rest_after_round_s: 60,
    members: [member("m-a", "face_pull"), member("m-b", "lateral_raise")],
  };
  return prepared(
    [group, ...after],
    [
      preparedItem("m-a", "face_pull", "Face pull", { group_id: "g-1" }),
      preparedItem("m-b", "lateral_raise", "Lateral raise", { group_id: "g-1" }),
      ...after.map((item) => preparedItem(item.id, item.exercise, readable(item.exercise))),
    ],
    { prediction: { total_s: 600, by_item: { "g-1": 600 }, by_section: {} }, ...extra },
  );
}

/** "bench_press" -> "Bench press". */
const readable = (slug: string) => (slug[0]!.toUpperCase() + slug.slice(1)).replaceAll("_", " ");

/**
 * The event that swaps to this exercise as today's sheet would: what the prepared workout knows of
 * it (a substitute), else one never done.
 */
export function swapTo(
  itemId: string,
  slug: string,
  workout?: Pick<PreparedWorkout, "items">,
): Extract<WorkoutEvent, { type: "SWAP" }> {
  const known = workout && fromPrepared([workout]).find((e) => e.slug === slug);
  const exercise = known ?? listedExercise(slug, readableSlug(slug));
  return { type: "SWAP", itemId, to: { exercise, eachSide: exercise.is_unilateral } };
}
