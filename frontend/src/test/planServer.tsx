// A small stand-in for the server's plan routes, for tests of the week: it applies the ops it is
// sent (see PlanStore), undoes the newest one and prepares workouts.
import { screen } from "@testing-library/react";

import type { AgentChange, ExerciseDetail, UndoneOut } from "../api/queries";
import { PlanScreen } from "../features/plan/PlanScreen";
import type { PlanDocument } from "../features/plan/ops";
import { PlanStore } from "./planStore";
import { todayAnswer } from "./todayFixtures";
import { fakeMe, json, renderScreen } from "./render";
import { exerciseItem, exerciseSummary, prepared, type PreparedWorkout, repsSet } from "./workoutFixtures";

export const PLAN = "00000000-0000-4000-8000-0000000000b1";

const NAMES: Record<string, string> = {
  barbell_squat: "Barbell squat",
  bench_press: "Bench press",
  romanian_deadlift: "Romanian deadlift",
  face_pull: "Face pull",
  lateral_raise: "Lateral raise",
  side_plank: "Side plank",
  leg_press: "Leg press",
};

/** Day A: two lifts and a finisher; Day B: a lift, a superset and a plank; Day C: nothing. */
export function threeDays(): PlanDocument {
  const member = (id: string, exercise: string, weight_kg: string) => ({
    id,
    exercise,
    target: { kind: "reps" as const, min: 12, max: 15 },
    weight_kg,
    side: null,
    cues: "",
  });
  return {
    name: "Three-day strength",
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
              exerciseItem("i-squat", "barbell_squat", [repsSet("sq1", 90), repsSet("sq2", 90)]),
              exerciseItem("i-bench", "bench_press", [repsSet("be1", 90)]),
            ],
          },
          { id: "s-f", name: "Finisher", items: [exerciseItem("i-press", "leg_press", [repsSet("pr1", 60)])] },
        ],
      },
      {
        id: "w-b",
        name: "Day B",
        notes: "",
        weekday: 2,
        sections: [
          {
            id: "s-b",
            name: null,
            items: [
              exerciseItem("i-rdl", "romanian_deadlift", [repsSet("rd1", 120), repsSet("rd2", 120)]),
              {
                type: "group",
                id: "g-1",
                kind: "superset",
                rounds: 3,
                rest_after_round_s: 75,
                members: [member("m-pull", "face_pull", "20.000"), member("m-raise", "lateral_raise", "8.000")],
              },
              exerciseItem("i-plank", "side_plank", [
                repsSet("pl1", 30, { target: { kind: "time", min_s: 40, max_s: 40 }, weight_kg: null }),
              ]),
            ],
          },
        ],
      },
      { id: "w-c", name: "Day C", notes: "", weekday: 4, sections: [{ id: "s-c", name: null, items: [] }] },
    ],
  };
}

const summary = (slug: string) =>
  exerciseSummary(slug, NAMES[slug] ?? slug, slug === "side_plank" ? "time" : "weight_reps");
const exercise = (slug: string): ExerciseDetail => ({
  ...summary(slug),
  aliases: [],
  cues: [],
  instructions: [],
  substitutions: slug === "romanian_deadlift" ? [{ slug: "leg_press", name: "Leg press", reason: "Kinder" }] : [],
});

interface Options {
  document?: PlanDocument;
  followed?: boolean;
  wide?: boolean;
  /** The prepared items of each workout, by its id; a workout left out is not known (500). */
  figures?: Record<string, PreparedWorkout["items"]>;
  day?: string;
  /** What agents changed and the person has not looked at, the newest first. */
  changes?: AgentChange[];
  /** Agents are switched on. */
  agents?: boolean;
  /** Opened with the review, as from the agents' page. */
  review?: boolean;
  /** What replaces an answer, by "METHOD path-ending". */
  answers?: Record<string, () => Response | Promise<Response>>;
}

/** Shows the week at /plan/<id>; `sent` lists the ops of every PATCH, `plan` is the server's. */
export async function showWeek({
  document = threeDays(),
  followed = true,
  wide = false,
  figures = {},
  day,
  changes = [],
  agents = false,
  review = false,
  answers = {},
}: Options = {}) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const server = new PlanStore(document);
  /** The agents' changes on the server; `asItWas` is its answer to an undo, `asked` what was sent. */
  const agent = {
    unseen: changes,
    asItWas: "workouts" as UndoneOut["as_it_was"],
    asked: [] as { path: string; body: Record<string, unknown> }[],
  };
  const seen = (ids: string[]) => {
    agent.unseen = agent.unseen.filter((change) => !ids.includes(change.revision_id));
  };
  const plan = () => ({
    id: PLAN,
    is_active: followed,
    revision_id: server.revisionId,
    followed_since: followed ? "2026-12-01T08:00:00Z" : null,
    workouts_done: 0,
    unseen_agent_changes: agent.unseen.map((change) => change.revision_id),
    document: server.document,
    prediction: {
      sets_by_muscle: {},
      week_total_s: 0,
      workouts: Object.fromEntries(
        (server.document.workouts ?? []).map((w) => [
          w.id,
          { total_s: (w.sections ?? []).some((s) => s.items?.length) ? 3480 : 0, by_item: {}, by_section: {} },
        ]),
      ),
    },
  });
  const answer = async (method: string, { pathname: path, searchParams }: URL, body: string): Promise<Response> => {
    const slugs = searchParams.getAll("slug");
    const replaced = Object.entries(answers).find(([key]) => `${method} ${path}`.endsWith(key));
    if (replaced) return replaced[1]();
    if (path === "/api/v1/auth/me") return json(fakeMe);
    if (path === "/api/v1/today")
      return json(todayAnswer({ plan_id: followed ? PLAN : "00000000-0000-4000-8000-0000000000b9" }));
    if (path === "/api/v1/plans") return json([plan()]);
    if (path === `/api/v1/plans/${PLAN}` && method === "GET") return json(plan());
    if (path === `/api/v1/plans/${PLAN}`) return server.patch(body, plan);
    if (path.endsWith("/unseen-agent-changes")) return json(agent.unseen);
    if (path.endsWith("/revisions/seen")) {
      const asked = JSON.parse(body) as { revision_ids: string[] };
      agent.asked.push({ path: "seen", body: asked });
      seen(asked.revision_ids);
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/conflicts")) return json([]);
    if (path.endsWith("/undo")) {
      const id = path.split("/").at(-2)!;
      const asked = JSON.parse(body) as { seen?: string[] };
      agent.asked.push({ path: `undo ${id}`, body: asked });
      seen([id, ...(asked.seen ?? [])]);
      return server.undo(id, () => ({ ...plan(), as_it_was: agent.asItWas }), body);
    }
    if (path.endsWith("/revisions")) return json(server.made.map((id) => ({ id })));
    if (path.startsWith("/api/v1/exercises/")) return json(exercise(path.split("/").at(-1)!));
    if (path === "/api/v1/exercises" && slugs.length > 0) return json(slugs.map(summary));
    if (path === "/api/v1/exercises")
      return json(["bench_press", "leg_press"].map((slug) => exerciseSummary(slug, NAMES[slug]!)));
    if (path === "/api/v1/muscles") return json(["back", "chest"]);
    if (path === "/api/v1/workouts/prepare") {
      const { workout_id } = JSON.parse(body) as { workout_id: string };
      const items = figures[workout_id];
      return items ? json(prepared([], items)) : json({ error: { code: "internal" } }, 500);
    }
    if (path.startsWith("/api/v1/progress/")) return json({ sessions: [] });
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    answer(
      init?.method ?? "GET",
      new URL(String(input), "http://localhost"),
      String(init?.body ?? ""),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const shown = renderScreen(
    <PlanScreen />,
    "/plan/$planId",
    `/plan/${PLAN}${day ? `?day=${day}` : ""}${review ? "?review=true" : ""}`,
  );
  shown.queryClient.setQueryData(["auth", "providers"], { agents });
  await screen.findByRole("heading", { level: 1, name: document.name });
  if (document.workouts?.length) await screen.findAllByText("Romanian deadlift");
  return { ...shown, server, agent, plan, sent: server.sent, fetchMock };
}
