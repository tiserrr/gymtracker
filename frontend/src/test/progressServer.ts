// A fake server for the Progress screen: invented answers, asked for by period and lift.
import type { components } from "../api/schema";
import { json } from "./render";

type Schemas = components["schemas"];
export type Strength = Schemas["Strength"];
export type Lift = Schemas["ExerciseProgress"];
export type Figures = Schemas["SetFigures"];

export const figures = (kg: number | null, reps: number | null, over: Partial<Figures> = {}): Figures => ({
  kg: kg === null ? null : kg.toFixed(3),
  reps,
  seconds: null,
  meters: null,
  ...over,
});

export function strength(over: Partial<Strength> = {}): Strength {
  return {
    line: { percent: null, lifts: [], points: [], sessions_missing: 6 },
    improved: [],
    first_latest: [],
    lifts: [],
    summary_lift: null,
    workouts: 0,
    since: null,
    ...over,
  };
}

export function liftProgress(over: Partial<Lift> = {}): Lift {
  return {
    measure: "weight_reps",
    unilateral: false,
    points: [],
    records: { heaviest: null, e1rm: null, volume: null },
    sessions: [],
    rep_bests: [],
    held: null,
    goal: null,
    pace_weeks: null,
    results: [],
    records_count: 0,
    ...over,
  };
}

export interface Session {
  date: string;
  kg: number | null;
  reps: number | null;
  seconds?: number;
  side?: "left" | "right";
  pain?: number;
  record?: boolean;
}

/** A lift's answer from one set per entry; entries of one date are one session. */
export function liftOf(entries: Session[], over: Partial<Lift> = {}): Lift {
  const dates = [...new Set(entries.map((entry) => entry.date))];
  const kg = (value: number | null) => (value ? value.toFixed(3) : null);
  return liftProgress({
    unilateral: entries.some((entry) => entry.side),
    points: entries.map((entry) => ({
      session_id: `s-${entry.date}`,
      date: entry.date,
      side: entry.side ?? null,
      heaviest_kg: kg(entry.kg),
      e1rm_kg: entry.kg && entry.reps ? (Math.round(entry.kg * (30 + entry.reps) / 3) / 10).toFixed(3) : null,
      volume_kg: entry.kg && entry.reps ? (entry.kg * entry.reps).toFixed(3) : null,
      best_reps: entry.reps,
      best_time_s: entry.seconds ?? null,
      best_distance_m: null,
      max_pain: entry.pain ?? null,
      records: [],
    })),
    sessions: dates.map((date) => {
      const sets = entries.filter((entry) => entry.date === date);
      return {
        session_id: `s-${date}`,
        date,
        record: sets.some((entry) => entry.record),
        sets: sets.map((entry) => ({
          set_index: 0,
          side: entry.side ?? null,
          weight_kg: kg(entry.kg),
          reps: entry.reps,
          duration_s: entry.seconds ?? null,
          distance_m: null,
          pain: entry.pain ?? null,
          completed_at: `${date}T18:00:00Z`,
        })),
      };
    }),
    results: dates.map((_, i) => (i === 0 ? "first" : "better")),
    records_count: entries.filter((entry) => entry.record).length,
    ...over,
  });
}

export const benchExercise = {
  slug: "bench",
  name: "Bench press",
  images: [],
  primary_muscles: ["chest"],
  secondary_muscles: [],
  equipment: "barbell",
};

interface Answers {
  strength: (period: string) => Strength | Response;
  lift?: (slug: string, period: string | null) => Lift | Response;
  wall?: (period: string) => { stacks: unknown[] };
}

/** Stubs `fetch`; the addresses asked are in the returned mock. */
export function stubProgress({ strength, lift, wall }: Answers) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const period = url.searchParams.get("period");
    // A Response or a promise (still on its way) is passed on as it is.
    const answer = (body: unknown) =>
      body instanceof Response || body instanceof Promise ? body : json(body);
    if (url.pathname === "/api/v1/progress/strength") return answer(strength(period!));
    if (url.pathname === "/api/v1/progress/wall" && wall) return answer(wall(period!));
    const slug = url.pathname.split("/").at(-1)!;
    if (url.pathname.startsWith("/api/v1/progress/exercises/") && lift) return answer(lift(slug, period));
    if (url.pathname.startsWith("/api/v1/exercises/")) return json({ ...benchExercise, slug });
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
