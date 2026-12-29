// What an agent changed in the invented three-day plan (`planServer.tsx`).
import type { AgentChange } from "../api/queries";

const library = (slug: string, name: string) => ({ slug, name, images: [], is_custom: false });

/** Friday's leg press became a squat, by Claude this morning; `parts` say what is different. */
export function agentChange(parts: Partial<AgentChange> = {}): AgentChange {
  return {
    revision_id: "4e000000-0000-4000-8000-000000000001",
    plan_id: "00000000-0000-4000-8000-0000000000b1",
    kind: "changed",
    workouts: [{ name: "Day A", weekday: 0 }],
    whole_plan: false,
    lines: [
      { key: "exercise_swapped", workout: "Day A", exercises: ["leg_press", "barbell_squat"], values: {} },
      { key: "weight", workout: "Day A", exercises: ["bench_press"], values: { from: "50", to: "52.5" } },
    ],
    exercises: [
      library("leg_press", "Leg Press"),
      library("barbell_squat", "Barbell Squat"),
      library("bench_press", "Bench Press"),
      library("romanian_deadlift", "Romanian Deadlift"),
    ],
    unseen: true,
    at: "2026-12-16T10:10:00Z",
    agent: "Claude",
    reason: "The leg press is always taken.",
    ...parts,
  };
}

export const SECOND = "4e000000-0000-4000-8000-000000000002";
/** An older one, about Wednesday. */
export const olderChange = (parts: Partial<AgentChange> = {}) =>
  agentChange({
    revision_id: SECOND,
    at: "2026-12-13T10:05:00Z",
    workouts: [{ name: "Day B", weekday: 2 }],
    lines: [{ key: "rest", workout: "Day B", exercises: ["romanian_deadlift"], values: { from: 120, to: 90 } }],
    reason: null,
    ...parts,
  });
