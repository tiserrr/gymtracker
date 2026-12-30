// The server's answers about agents, for the tests of the Agents pages. Invented data.
import type { ActivityLine, Connection } from "../api/agents";
import { fakeMe, json, stubFetch } from "./render";

export const ADDRESS = "https://gym.example.com/mcp";

export const claude: Connection = {
  id: "c1a0de00-0000-4000-8000-000000000001",
  name: "Claude",
  host: "claude.ai",
  scopes: ["history:read", "plans:write", "workouts:write"],
  connected_at: "2026-11-28T09:00:00Z",
  last_used_at: "2026-12-16T10:10:00Z",
  signed_in: true,
};
export const helper: Connection = {
  id: "c1a0de00-0000-4000-8000-000000000002",
  name: "Training helper",
  host: null,
  scopes: ["history:read"],
  connected_at: "2026-12-01T09:00:00Z",
  last_used_at: "2026-12-09T09:12:00Z",
  signed_in: true,
};

let made = 0;
/** A read of the plan by Claude this morning; `parts` say what is different. */
export function line(parts: Partial<ActivityLine> = {}): ActivityLine {
  made += 1;
  return {
    id: `a0000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
    at: "2026-12-16T10:08:00Z",
    connection_id: claude.id,
    agent: "Claude",
    tools: ["get_plan"],
    calls: 1,
    error_code: null,
    made_something: false,
    change: null,
    workout: null,
    ...parts,
  };
}

type Change = NonNullable<ActivityLine["change"]>;
export function changed(change: Partial<Change> = {}, parts: Partial<ActivityLine> = {}): ActivityLine {
  return line({
    at: "2026-12-16T10:10:00Z",
    tools: ["change_plan"],
    made_something: true,
    change: {
      revision_id: "4e000000-0000-4000-8000-000000000001",
      plan_id: "91a00000-0000-4000-8000-000000000001",
      kind: "changed",
      workouts: [{ name: "Day C", weekday: 4 }],
      whole_plan: false,
      unseen: false,
      lines: [
        { key: "exercise_swapped", workout: "Day C", exercises: ["Leg_Press", "Barbell_Squat"], values: {} },
        { key: "rest", workout: "Day C", exercises: ["Plank"], values: { from: 120, to: 90 } },
        { key: "weight", workout: "Day C", exercises: ["Plank"], values: { from: "10", to: null } },
      ],
      exercises: [
        { slug: "Leg_Press", name: "Leg press", images: [], is_custom: false },
        { slug: "Barbell_Squat", name: "Barbell squat", images: [], is_custom: false },
        { slug: "Plank", name: "Plank", images: [], is_custom: false },
      ],
      ...change,
    },
    ...parts,
  });
}

export const logged = (parts: Partial<ActivityLine> = {}) =>
  line({
    at: "2026-12-11T20:14:00Z",
    tools: ["log_workout"],
    made_something: true,
    workout: {
      id: "5e000000-0000-4000-8000-000000000001",
      date: "2026-12-11",
      name: "Day C",
      blocks: [false, false, false, false, false, false, true, false],
    },
    ...parts,
  });

export const noPlan = {
  plan_id: null,
  workouts: [],
  week: [],
  next: null,
  done_this_week: 0,
  done_sessions: [],
  rotated_from: null,
  active_session_id: null,
  unseen_agent_changes: [],
};

type Answers = Parameters<typeof stubFetch>[0];
interface AgentsServer {
  connections?: Connection[];
  lines?: ActivityLine[];
  more?: string | null;
  me?: Partial<typeof fakeMe>;
  agents?: boolean;
  answers?: Answers;
}

/** The app's server with agents switched on and Sam signed in. */
export function agentsServer(given: AgentsServer = {}) {
  const { connections = [], lines = [], more = null, me = {}, agents = true, answers = {} } = given;
  return stubFetch({
    "GET /api/v1/auth/providers": () => json({ google: true, demo: true, agents }),
    "GET /api/v1/auth/me": () => json({ ...fakeMe, ...me }),
    "GET /api/v1/today": () => json(noPlan),
    "GET /api/v1/agents/connections": () => json({ address: ADDRESS, connections }),
    "GET /api/v1/agents/activity": () => json({ lines, more }),
    "GET /api/v1/me/about": () => json({ answers: [], limits_consent: false }),
    "GET /api/v1/me/about/consent": () => json({ limits: false }),
    ...answers,
  });
}
