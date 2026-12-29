// The changes of the pictures of stage 2 (`docs/design/redesign/source/agents.js`), made by an agent
// that calls itself Claude through the real MCP server, in the pictures' week. Only the times are
// the browser's: "today, 14:10" on whatever day the test runs.
import { type Browser, expect, type Page } from "@playwright/test";

import { connect, done } from "./agent";
import { apiPost, planOf, syncDone } from "./helpers";
import { activate, open, patchPlan, pictureWeek, setUp, type Size } from "./screens";

type Item = { id: string; exercise: string; sets: { id: string }[] };
interface Read {
  plan_id: string;
  revision_id: string;
  document: { workouts: { id: string; sections: { id: string; items: Item[] }[] }[] };
}

/** An account in the pictures' week with Claude connected to it, in a window as `open` makes it. */
export async function withClaude(browser: Browser, name: string, size?: Size) {
  const page = await open(browser, name, undefined, size);
  await setUp(page);
  await expect(page).toHaveURL(/\/$/);
  const planId = await activate(page, pictureWeek() as ReturnType<typeof planOf>);
  const { agent, use: ask } = await connect(page, "Claude");
  await agent.answer;

  const read = () => done<Read>(ask("get_plan", { plan_id: planId }));
  const change = async (reason: string, opsOf: (day: Item[][], sections: string[]) => object[]) => {
    const { revision_id, document } = await read();
    const sections = document.workouts.map((workout) => workout.sections[0]!);
    const ops = opsOf(sections.map((section) => section.items), sections.map(({ id }) => id));
    await done(ask("change_plan", { plan_id: planId, base_revision_id: revision_id, ops, reason }));
  };
  const update = (id: string, fields: object) => ({ op: "update", id, fields });

  return {
    page,
    planId,
    ask,
    read,
    close: () => agent.close(),
    rowing: () =>
      change("You asked for shorter breaks when you row.", ([, b]) =>
        b![5]!.sets.map((set) => update(set.id, { rest_s: 30 })),
      ),
    superset: () =>
      change("You wanted to save time on Mondays.", ([a], [section]) => {
        const member = (exercise: string, weight_kg: string, min: number, max: number) => ({
          exercise,
          target: { kind: "reps", min, max },
          weight_kg,
        });
        const members = [member("triceps_pushdown", "25", 12, 15), member("one-arm_dumbbell_row", "24", 10, 12)];
        return [
          {
            op: "insert",
            parent_id: section,
            index: 4,
            entity: { type: "group", kind: "superset", rounds: 3, rest_after_round_s: 90, members },
          },
          { op: "delete", id: a![4]!.id },
          { op: "delete", id: a![5]!.id },
        ];
      }),
    /** The person's own: the deadlift from 65 kg to 67.5. */
    deadlift: async () => {
      const { document } = await read();
      const sets = document.workouts[1]!.sections[0]!.items[0]!.sets;
      await patchPlan(page, planId, sets.map((set) => update(set.id, { weight_kg: "67.5" })));
    },
    friday: () =>
      change(
        "You said the leg press is always taken on Friday evenings. Squats train the same muscles. " +
          "I shortened a rest and took out one set of planks, so Friday still fits in 45 minutes.",
        ([, , c]) => [
          update(c![0]!.id, { exercise: "barbell_squat" }),
          ...c![1]!.sets.map((set) => update(set.id, { rest_s: 90 })),
          { op: "delete", id: c![2]!.sets[1]!.id },
        ],
      ),
    /** Day C as told on a chat, a week after the same workout done with the app. */
    dictated: async () => {
      const { document } = await read();
      const dayC = pictureWeek().workouts[2]!;
      await syncDone(page, [{ ago: 12, plan: dayC }]);
      const reps = (kg: number, ...all: number[]) => all.map((n) => ({ kg, reps: n }));
      await done(
        ask("log_workout", {
          date: new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10),
          plan_id: planId,
          workout_id: document.workouts[2]!.id,
          reason: "You told me about it",
          items: [
            { slug: "leg_press", sets: reps(130, 15, 15, 12) },
            { slug: "wide-grip_lat_pulldown", sets: reps(50, 8, 8, 7) },
            { slug: "plank", sets: [{ seconds: 50 }, { seconds: 50 }] },
          ],
        }),
      );
    },
  };
}

/** Today at 14:10, yesterday at 19:32, and so on back, on the clock of the browser's machine. */
const TIMES = [
  [0, 14, 10],
  [1, 19, 32],
  [3, 10, 5],
] as const;
const at = ([days, hour, minute]: readonly [number, number, number]) => {
  const day = new Date();
  day.setDate(day.getDate() - days);
  day.setHours(hour, minute, 0, 0);
  return day.toISOString();
};

/** The times of the pictures, on the line, in the review and in the history. In the browser only. */
export async function picturedTimes(page: Page) {
  await page.route("**/unseen-agent-changes", async (route) => {
    const response = await route.fetch();
    const changes = (await response.json()) as { at: string }[];
    changes.forEach((change, i) => (change.at = at(TIMES[i]!)));
    await route.fulfill({ response, json: changes });
  });
  await page.route("**/revisions", async (route) => {
    const response = await route.fetch();
    const revisions = (await response.json()) as { created_at: string }[];
    const times = [TIMES[0], [0, 12, 20], TIMES[1], TIMES[2], [7, 9, 0], [14, 9, 0], [15, 9, 0], [79, 9, 0]] as const;
    [...revisions].reverse().forEach((revision, i) => (revision.created_at = at(times[i]!)));
    await route.fulfill({ response, json: revisions });
  });
}

/** The oldest rows of the history picture: the settings changed, a change undone. */
export async function olderHistory(page: Page, planId: string) {
  await patchPlan(page, planId, [{ op: "update", id: "plan", fields: { notes: "Invented." } }]);
  const revisions = (await (await page.request.get(`/api/v1/plans/${planId}/revisions`)).json()) as { id: string }[];
  await apiPost(page, `/api/v1/plans/${planId}/revisions/${revisions.at(-1)!.id}/undo`, { mode: "only_this" });
  const deload = { every_weeks: 6, set_factor: 0.6 };
  await patchPlan(page, planId, [{ op: "update", id: "plan", fields: { deload } }]);
}
