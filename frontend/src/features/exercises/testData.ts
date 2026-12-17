// Invented library rows for the exercise screens' tests.
import type { ExerciseDetail, ExerciseSummary } from "../../api/queries";

export function summary(over: Partial<ExerciseSummary> = {}): ExerciseSummary {
  return {
    slug: "romanian-deadlift",
    name: "Romanian deadlift",
    body_areas: [],
    body_region: "lower",
    category: "strength",
    equipment: "barbell",
    images: ["romanian-deadlift/0.jpg", "romanian-deadlift/1.jpg"],
    is_custom: false,
    is_unilateral: false,
    measure: "weight_reps",
    pattern: "hinge",
    primary_muscles: ["hamstrings"],
    secondary_muscles: ["glutes", "lower back"],
    source: "library",
    ...over,
  };
}

export function detail(over: Partial<ExerciseDetail> = {}): ExerciseDetail {
  return {
    ...summary(),
    aliases: [],
    cues: ["Push your hips back, knees soft.", "Keep the bar close to your legs."],
    instructions: ["Stand tall and hold the bar at your thighs.", "Drive your hips forward."],
    substitutions: [
      { slug: "leg-press", name: "Leg press", reason: "When your lower back needs a day off" },
    ],
    ...over,
  };
}
