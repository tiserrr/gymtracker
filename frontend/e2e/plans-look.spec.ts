// Every screen of Today and the plans (redesign plan 3), at 1440 and at 390 wide, with text at
// 100% and at 200%: no axe violations, no sideways scroll, no text over other text. It runs with
// the other whole-look checks, after the rest (the name ends in look.spec.ts for that).
import { expect, type Page, test } from "@playwright/test";

import {
  apiDelete,
  apiPatch,
  apiPost,
  expectLift,
  expectNoAxeViolations,
  followPlan,
  overlappingText,
  planOf,
  serverSession,
  sessionIdOf,
  settle,
  signUp,
  textSize,
} from "./helpers";

type Within = "body" | '[role="dialog"]' | '[role="alertdialog"]';

/** One screen at both text sizes; what is found is collected, so one run shows all of it. */
async function check(page: Page, screen: string, within: Within = "body") {
  for (const percent of [100, 200]) {
    await textSize(page, percent);
    // The new size comes with the next frames, a sheet's rise or a plate's landing with them.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await settle(page);
    const where = `${screen}, text ${percent}%`;
    await test.step(where, async () => {
      await expectNoAxeViolations(page);
      const beyond = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect.soft(beyond, `${where}: sideways scroll`).toBeLessThanOrEqual(0);
      const overlaps = await overlappingText(page, within, { allowUnderStickyBar: true });
      expect.soft(overlaps, `${where}: overlapping text`).toEqual([]);
    });
  }
  await textSize(page, 100);
}

const plan = () =>
  planOf("Invented whole day", [
    { exercise: "barbell_squat", sets: 2, reps: [6, 8], kg: "60", rest: 90 },
    { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
    {
      superset: [
        { exercise: "dumbbell_bench_press", reps: [8, 8], kg: "20" },
        { exercise: "one-arm_dumbbell_row", reps: [8, 8], kg: "20" },
      ],
      rounds: 2,
      rest: 60,
    },
  ]);

/** A first workout of one set, so that Today has blocks and a plate to show. */
async function oneWorkoutDone(page: Page) {
  await followPlan(
    page,
    planOf("Invented short day", [
      { exercise: "barbell_squat", sets: 1, reps: [5, 5], kg: "60", rest: 60 },
    ]),
  );
  await page.getByRole("button", { name: "Start workout" }).click();
  const sessionId = await sessionIdOf(page);
  await page.getByRole("button", { name: "Set done" }).click();
  await serverSession(page, sessionId, 1);
  await expect.poll(async () => {
    const today = (await (await page.request.get("/api/v1/today")).json()) as {
      done_this_week: number;
    };
    return today.done_this_week;
  }).toBe(1);
}

interface PlanOut {
  id: string;
  revision_id: string;
  document: { workouts: { sections: { items: { sets?: { id: string }[] }[] }[] }[] };
}

/** Today's states, on the account the test is signed in to. */
async function todayStates(page: Page, size: string) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "Your first plate is waiting" }),
  ).toBeVisible();
  await check(page, `${size}: first day`);

  await oneWorkoutDone(page);
  await followPlan(page, plan());
  await expect(page.locator(".today__won")).toBeVisible();
  await check(page, `${size}: Today with history`);
  await page.getByRole("button", { name: "Other day" }).click();
  await check(page, `${size}: Other day`, '[role="dialog"]');
  await page.keyboard.press("Escape");

  // A later day: which workout is today's is not known.
  await page.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    await route.fulfill({ response, json: { ...body, workouts: [], next: null } });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Choose a workout" })).toBeVisible();
  await check(page, `${size}: choose a workout`);
  await page.unroute("**/api/v1/today");

  await followPlan(page, plan());
  await page.getByRole("button", { name: "Start workout" }).click();
  await expectLift(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await check(page, `${size}: Today with a workout going on`);
}

/** The plan screens, on a followed plan with a second one beside it. */
async function planScreens(page: Page, size: "desktop" | "phone") {
  const created = await apiPost<{ id: string }>(page, "/api/v1/plans/import", { document: plan() });
  await apiPost(page, `/api/v1/plans/${created.id}/activate`, {});
  await apiPost(page, "/api/v1/plans/import", {
    document: { ...plan(), name: "Invented other plan" },
  });

  await page.goto("/plans");
  await expect(page.getByRole("button", { name: "More for Invented other plan" })).toBeVisible();
  await check(page, `${size}: plans`);

  await page.goto("/plan");
  const squat =
    size === "phone"
      ? page.locator(".week-row button").filter({ hasText: "Barbell Squat" })
      : page.locator(".week-item__open").filter({ hasText: "Barbell Squat" });
  await expect(squat).toBeVisible();
  await check(page, `${size}: week`);

  if (size === "phone") {
    await page.getByRole("button", { name: "Edit" }).click();
    await check(page, `${size}: Edit mode`);
    await squat.click();
    await check(page, `${size}: exercise sheet`, '[role="dialog"]');
    await page.getByRole("button", { name: "Close" }).click();
    await page.locator(".week-row button").filter({ hasText: "Dumbbell Bench Press" }).click();
    await check(page, `${size}: superset sheet`, '[role="dialog"]');
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Plan settings" }).click();
    await check(page, `${size}: plan settings`, '[role="dialog"]');
    await page.keyboard.press("Escape");
  } else {
    await squat.click();
    await expect(page.getByRole("complementary", { name: "Details" })).toBeVisible();
    await check(page, `${size}: exercise details`);
    await page.locator(".week-item__open").filter({ hasText: "Dumbbell Bench Press" }).click();
    await check(page, `${size}: superset details`);
    await page.getByRole("button", { name: "Plan settings" }).click();
    await expect(page.getByRole("heading", { name: "Plan settings" })).toBeVisible();
    await check(page, `${size}: plan settings`);
  }

  // Two changes of one figure, so that undoing the older one has something to ask about.
  for (const rest_s of [100, 110]) {
    const now = (await (await page.request.get(`/api/v1/plans/${created.id}`)).json()) as PlanOut;
    const id = now.document.workouts[0]!.sections[0]!.items[0]!.sets![0]!.id;
    await apiPatch(page, `/api/v1/plans/${created.id}`, {
      base_revision_id: now.revision_id,
      ops: [{ op: "update", id, fields: { rest_s } }],
    });
  }
  await page.goto(`/plan/${created.id}/history`);
  const undo = page.getByRole("button", { name: /^Undo: / });
  await expect(undo.first()).toBeVisible();
  await check(page, `${size}: history`);
  await undo.nth(1).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await check(page, `${size}: undo conflict`, '[role="alertdialog"]');
  await page.keyboard.press("Escape");
}

/** Today without a plan but with history, and a plan with nothing to offer. */
async function emptyStates(page: Page, size: string) {
  const empty = planOf("Invented empty day", []);
  await apiPost(page, "/api/v1/plans/import", { document: empty }).then((created) =>
    apiPost(page, `/api/v1/plans/${(created as { id: string }).id}/activate`, {}),
  );
  await page.goto("/");
  await expect(page.getByText("Nothing in this workout yet")).toBeVisible();
  await check(page, `${size}: an empty workout`);

  const bare = await apiPost<{ id: string }>(page, "/api/v1/plans/import", {
    document: { ...planOf("x", []), workouts: [] },
  });
  await apiPost(page, `/api/v1/plans/${bare.id}/activate`, {});
  await page.reload();
  await expect(page.getByRole("heading", { name: "No workouts yet" })).toBeVisible();
  await check(page, `${size}: a plan with no workouts`);

  await apiDelete(page, `/api/v1/plans/${bare.id}`);
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Choose a plan to follow" }),
  ).toBeVisible();
  await check(page, `${size}: history and no plan`);
}

for (const [size, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test.describe(size, () => {
    test.use({ viewport });

    test(`Today's states on the ${size}`, async ({ page }) => {
      test.setTimeout(180_000);
      await signUp(page, `e2e-look-today-${size}`);
      await todayStates(page, size);
    });

    test(`the plan screens on the ${size}`, async ({ page }) => {
      test.setTimeout(180_000);
      await signUp(page, `e2e-look-plans-${size}`);
      await planScreens(page, size);
    });

    test(`Today with nothing to offer on the ${size}`, async ({ page }) => {
      test.setTimeout(180_000);
      await signUp(page, `e2e-look-empty-${size}`);
      await oneWorkoutDone(page);
      await emptyStates(page, size);
    });
  });
}
