// A fake server for the Progress screen: invented answers, asked for by period and lift.
import type { components } from "../api/schema";
import { json } from "./render";

type Schemas = components["schemas"];
export type Strength = Schemas["Strength"];
export type Lift = Schemas["ExerciseProgress"];
export type Figures = Schemas["SetFigures"];
export type WallAnswer = Schemas["WallView"];
export type PlatesAnswer = Schemas["PlatesView"];
export type WonPlate = Schemas["WonPlate"];
export type CompareAnswer = Schemas["Comparison"];
export type TimeAnswer = Schemas["TimeView"];
export type RecordsAnswer = Schemas["RecordsView"];
export type MonthAnswer = Schemas["MonthPage"];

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
    best: null,
    has_plate: false,
    ...over,
  };
}

const estimate = (kg: number, reps: number) =>
  (Math.round((kg * (30 + reps)) / 3) / 10).toFixed(3);

export interface Session {
  date: string;
  kg: number | null;
  reps: number | null;
  seconds?: number;
  side?: "left" | "right";
  pain?: number;
  record?: boolean;
}

type Values = Pick<Lift["sessions"][number], "e1rm_kg" | "heaviest_kg" | "best">;

/**
 * A lift's answer from one set per entry; entries of one date are one session. A session's
 * figures are those of its heaviest set; where sides are uneven, `values` states what the server
 * would answer for the day (the weaker side, or nothing).
 */
export function liftOf(
  entries: Session[],
  over: Partial<Lift> = {},
  values: Record<string, Partial<Values>> = {},
): Lift {
  const dates = [...new Set(entries.map((entry) => entry.date))];
  const kg = (value: number | null) => (value ? value.toFixed(3) : null);
  return liftProgress({
    unilateral: entries.some((entry) => entry.side),
    points: entries.map((entry) => ({
      session_id: `s-${entry.date}`,
      date: entry.date,
      side: entry.side ?? null,
      heaviest_kg: kg(entry.kg),
      e1rm_kg: entry.kg && entry.reps ? estimate(entry.kg, entry.reps) : null,
      volume_kg: entry.kg && entry.reps ? (entry.kg * entry.reps).toFixed(3) : null,
      best_reps: entry.reps,
      best_time_s: entry.seconds ?? null,
      best_distance_m: null,
      max_pain: entry.pain ?? null,
      records: [],
    })),
    sessions: dates.map((date) => {
      const sets = entries.filter((entry) => entry.date === date);
      const record = sets.some((entry) => entry.record);
      const top = sets.filter((entry) => entry.kg && entry.reps).sort((a, b) => b.kg! - a.kg!)[0];
      return {
        session_id: `s-${date}`,
        date,
        record,
        e1rm_kg: top ? estimate(top.kg!, top.reps!) : null,
        heaviest_kg: kg(top?.kg ?? null),
        best: record && top !== undefined,
        ...values[date],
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
    best: figures(Math.max(0, ...entries.map((entry) => entry.kg ?? 0)) || null, null),
    has_plate: over.goal != null,
    ...over,
  });
}

/** A workout's stack of `count` sets of one lift each; `bests` marks the personal bests. */
export function wallStack(
  date: string,
  lifts: string[],
  bests: number[] = [],
): WallAnswer["stacks"][number] {
  return {
    session_id: `w-${date}`,
    date,
    workout_name: "Day A",
    blocks: lifts.map((_, i) => bests.includes(i)),
    lifts,
  };
}

export function wallView(over: Partial<WallAnswer> = {}): WallAnswer {
  return {
    sets: (over.stacks ?? []).reduce((sum, stack) => sum + stack.blocks.length, 0),
    volume_kg: "0",
    stacks: [],
    weeks: [],
    muscles: [],
    balance: { push: 0, pull: 0, front: 0, back: 0 },
    lift_sets: null,
    ...over,
  };
}

export function platesView(over: Partial<PlatesAnswer> = {}): PlatesAnswer {
  return { road: null, no_road: null, ladder: [], points: [], plates: [], months: [], coming: [], ...over };
}

const totals = { workouts: 0, sets: 0, volume_kg: "0", personal_bests: 0 };

export function comparison(over: Partial<CompareAnswer> = {}): CompareAnswer {
  return {
    now: { first: "2026-12-01", last: "2026-12-16" },
    before: { first: "2026-11-01", last: "2026-11-16" },
    totals_now: totals,
    totals_before: totals,
    lifts: [],
    went_up: 0,
    ready: false,
    since: null,
    ...over,
  };
}

export function timeView(over: Partial<TimeAnswer> = {}): TimeAnswer {
  return { workouts: [], within: 0, predicted: 0, usual: [], gaps: [], sections: [], total: 0, ...over };
}

export function recordsView(over: Partial<RecordsAnswer> = {}): RecordsAnswer {
  return {
    records: [],
    highlights: { heaviest_day: null, most_sets_week: null, strongest_weekday: null },
    months: [],
    ...over,
  };
}

export function monthPage(over: Partial<MonthAnswer> = {}): MonthAnswer {
  return {
    month: "2026-11",
    workouts: 0,
    sets: 0,
    volume_kg: "0",
    plates: [],
    stacks: [],
    improved: [],
    heaviest: null,
    ...over,
  };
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
  wall?: (period: string, slug: string | null) => Partial<WallAnswer> | Response;
  plates?: (period: string, slug: string | null) => PlatesAnswer | Response;
  compare?: (span: string) => CompareAnswer | Response;
  time?: (period: string, workout: string | null) => TimeAnswer | Response;
  records?: () => RecordsAnswer | Response;
  month?: (month: string) => MonthAnswer | Response;
}

/** Stubs `fetch`; the addresses asked are in the returned mock. */
export function stubProgress({ strength, lift, wall, plates, compare, time, records, month }: Answers) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const period = url.searchParams.get("period");
    // A Response or a promise (still on its way) is passed on as it is.
    const answer = (body: unknown) =>
      body instanceof Response || body instanceof Promise ? body : json(body);
    if (url.pathname === "/api/v1/progress/strength") return answer(strength(period!));
    const chosen = url.searchParams.get("slug");
    if (url.pathname === "/api/v1/progress/wall" && wall) return answer(wall(period!, chosen));
    if (url.pathname === "/api/v1/progress/plates" && plates) return answer(plates(period!, chosen));
    if (url.pathname === "/api/v1/progress/compare" && compare) {
      return answer(compare(url.searchParams.get("span")!));
    }
    if (url.pathname === "/api/v1/progress/time" && time) {
      return answer(time(period!, url.searchParams.get("workout")));
    }
    if (url.pathname === "/api/v1/progress/records" && records) return answer(records());
    const slug = url.pathname.split("/").at(-1)!;
    if (url.pathname.startsWith("/api/v1/progress/months/") && month) return answer(month(slug));
    if (url.pathname.startsWith("/api/v1/progress/exercises/") && lift) return answer(lift(slug, period));
    if (url.pathname.startsWith("/api/v1/exercises/")) return json({ ...benchExercise, slug });
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
