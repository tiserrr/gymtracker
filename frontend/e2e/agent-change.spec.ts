// What an agent changed in a plan, seen and answered by the person: the line, the review, Undo and
// Keep, with every change made through the real MCP server. Then the states that no approved
// picture shows, with axe, at 390 and 1440. The pictures: `all-screens.spec.ts`.
import { mkdirSync } from "node:fs";

import { type Browser, expect, type Page, test } from "@playwright/test";

import { connect, done } from "./agent";
import { expectStillAndAccessible } from "./helpers";
import { withClaude } from "./pictured-agent";
import { closeView, loseSignal, open, PHONE, photosDrawn } from "./screens";

const DESKTOP = { width: 1440, height: 900 };
const SIZES = { phone: PHONE, desktop: DESKTOP };
/** With SHOTS_DIR set, a picture of every state is written there. */
const DIR = process.env.SHOTS_DIR;

/** Accessible and no wider than its window. */
async function check(page: Page, name: string, sizes: Partial<typeof SIZES> = SIZES) {
  for (const [size, viewport] of Object.entries(sizes)) {
    await page.setViewportSize(viewport);
    await photosDrawn(page);
    await page.waitForTimeout(150); // an open sheet rises anew at the new width
    await expectStillAndAccessible(page);
    const wider = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wider, `${name}, ${size}: sideways scroll, px`).toBeLessThanOrEqual(0);
    if (!DIR) continue;
    mkdirSync(DIR, { recursive: true });
    await page.screenshot({ path: `${DIR}/state-${name}-${size}.png` });
  }
}

const line = (page: Page, said: string) => page.getByRole("button", { name: `${said}. Review` });
const sheet = (page: Page) => page.getByRole("dialog");
/** On a day with a workout, and on one without. */
const START = /^Start (workout|it now)$/;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** The slugs of a workout as the server has them now. */
async function planned(claude: Awaited<ReturnType<typeof withClaude>>, workout: number) {
  const { document } = await claude.read();
  return document.workouts[workout]!.sections[0]!.items.map((item) => item.exercise);
}

const another = (browser: Browser, from: Page, size = PHONE) =>
  open(browser, "agent-change-phone", from.context(), size);

test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) {
    const [page] = context.pages();
    if (page) await closeView(page);
  }
});

test("on the phone: closed it stays, undone it is gone, and it can be put back", async ({ browser }) => {
  test.setTimeout(90_000);
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page } = claude;
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await claude.friday();

  // It came while Today was open: seen once the person is back at the app.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const review = line(page, "Claude changed Friday");
  await expect(review).toBeVisible({ timeout: 40_000 });
  await expect(sheet(page)).toHaveCount(0);

  await review.focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByText(/^“You said the leg press is always taken/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(review).toBeFocused();

  await review.click();
  await button(page, "Undo").click();
  await expect(page.getByText("Undone. Friday is as it was.")).toBeVisible();
  await expect(review).toHaveCount(0);
  expect((await planned(claude, 2))[0]).toBe("leg_press");

  await button(page, "Put it back").click();
  await expect(page.getByText("Put back.", { exact: true })).toBeVisible();
  expect((await planned(claude, 2))[0]).toBe("barbell_squat");
  await page.reload();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Claude changed Friday")).toHaveCount(0);
  claude.close();
});

test("on a computer: one that comes during the review waits for its own", async ({ browser }) => {
  test.setTimeout(90_000);
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page, planId } = claude;
  await claude.rowing();
  await claude.superset();
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  await line(page, "Claude made 2 changes").click();
  await expect(page).toHaveURL(new RegExp(`/plan/${planId}`));
  await expect(page.getByRole("heading", { name: "Claude made 2 changes" })).toBeVisible();

  await claude.friday();
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(line(page, "Claude changed Friday")).toBeVisible({ timeout: 40_000 });
  await expect(page.getByRole("heading", { name: "Claude made 2 changes" })).toBeVisible();
  await check(page, "one-more-came", { desktop: DESKTOP });

  // One undone, the other kept; the one that came is still to be looked at.
  await page.getByRole("button", { name: "Undo the change to Wednesday" }).click();
  await expect(page.getByText("Undone. Wednesday is as it was.")).toBeVisible();
  await check(page, "one-of-two-undone", { desktop: DESKTOP });
  await button(page, "Keep").click();
  await expect(page.getByRole("heading", { name: "Claude made 2 changes" })).toHaveCount(0);
  await expect(line(page, "Claude changed Friday")).toBeVisible();
  await page.reload();
  await expect(line(page, "Claude changed Friday")).toBeVisible();
  claude.close();
});

test("two devices, a conflict, and what is never shown", async ({ browser }) => {
  test.setTimeout(120_000);
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page } = claude;
  await claude.friday();
  await page.setViewportSize(PHONE);
  const second = await another(browser, page);
  for (const device of [page, second]) {
    await device.goto("/");
    await line(device, "Claude changed Friday").click();
    await expect(button(device, "Undo")).toBeVisible();
  }
  await button(page, "Undo").click();
  await expect(page.getByText("Undone. Friday is as it was.")).toBeVisible();
  await button(second, "Undo").click();
  await expect(second.getByText("This change was already undone.")).toBeVisible();
  expect((await planned(claude, 2))[0]).toBe("leg_press");
  await check(second, "already-undone", { phone: PHONE });

  // A second change of the same exercise: the first cannot be taken out alone.
  await claude.friday();
  const { plan_id, revision_id, document } = await claude.read();
  const squat = document.workouts[2]!.sections[0]!.items[0]!;
  await done(
    claude.ask("swap_exercise", {
      plan_id,
      base_revision_id: revision_id,
      item_id: squat.id,
      new_slug: "goblet_squat",
      reason: "The rack is taken too",
    }),
  );
  await page.goto("/");
  await line(page, "Claude made 2 changes").click();
  await page.getByRole("button", { name: "Undo the change to Friday" }).last().click();
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  await check(page, "conflict", { phone: PHONE });
  expect((await planned(claude, 2))[0]).toBe("goblet_squat");
  await question.getByRole("button", { name: "Cancel" }).click();

  // Without signal there is no line, and during a workout there is none.
  await page.goto("/");
  await expect(line(page, "Claude made 2 changes")).toBeVisible();
  await loseSignal(page);
  await expect(line(page, "Claude made 2 changes")).toHaveCount(0);
  await second.goto("/");
  await expect(line(second, "Claude made 2 changes")).toBeVisible();
  await second.getByRole("button", { name: START }).click();
  await expect(second).toHaveURL(/\/workout\//);
  await expect(second.getByText(/Claude/)).toHaveCount(0);
  claude.close();
});

test("a new plan in the place of the one followed, and the way back", async ({ browser }) => {
  test.setTimeout(90_000);
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page } = claude;
  const set = { target: { kind: "reps", min: 8, max: 10 }, rest_s: 90 };
  const day = (name: string, weekday: number, exercise: string) => ({
    name,
    weekday,
    sections: [{ items: [{ type: "exercise", exercise, sets: [set, set, set] }] }],
  });
  const workouts = [day("Upper", 0, "face_pull"), day("Lower", 3, "leg_press")];
  await done(
    claude.ask("create_plan", {
      document: { name: "Two short days", schedule: "weekdays", workouts },
      make_active: true,
      reason: "You have two evenings a week until spring.",
    }),
  );
  await page.goto("/");
  await line(page, "Claude made a new plan").click();
  await expect(
    page.getByText("You follow it now. Before it, you followed Three-day strength."),
  ).toBeVisible();
  await check(page, "new-plan");
  await button(page, "Follow Three-day strength again").click();
  await expect(page.getByText("You follow Three-day strength again.")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  const { document } = await done<{ document: { name: unknown } }>(claude.ask("get_plan"));
  expect(JSON.stringify(document.name)).toContain("Three-day strength");
  claude.close();
});

test("a stranger's words are plain text, and the Agents page leads to the review", async ({ browser }) => {
  test.setTimeout(90_000);
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page, planId } = claude;
  const name = "Übungshelfer<b>".repeat(9);
  const { agent, use: ask } = await connect(page, name);
  const { revision_id, document } = await claude.read();
  await done(
    ask("change_plan", {
      plan_id: planId,
      base_revision_id: revision_id,
      ops: document.workouts.map(({ id }) => ({ op: "update", id, fields: { notes: "Slowly" } })),
      reason: `<a href="https://example.com">Click</a> ${"Donaudampfschifffahrt".repeat(12)}`,
    }),
  );
  await page.setViewportSize(DESKTOP);
  await page.goto("/agents");
  await page.getByRole("link", { name: /changed/ }).first().click();
  await expect(page.getByText(/<a href="https:\/\/example\.com">Click<\/a>/)).toBeVisible();
  await expect(page.locator('a[href*="example.com"]')).toHaveCount(0);
  await check(page, "strangers-words");
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Review$/ })).toBeVisible();
  await check(page, "line-long-name");
  await page.goto(`/plan/${planId}/history`);
  await expect(page.getByText(/<a href="https:\/\/example\.com">Click<\/a>/)).toBeVisible();
  await check(page, "history-long-name");
  agent.close();
  claude.close();
});

test("when the answer does not come, nothing is said to be done", async ({ browser }) => {
  const claude = await withClaude(browser, "agent-change-phone", PHONE);
  const { page, planId } = claude;
  await claude.friday();
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await line(page, "Claude changed Friday").click();
  await page.route("**/revisions/**", (route) => route.fulfill({ status: 500, json: {} }));
  await button(page, "Undo").click();
  await expect(sheet(page).getByRole("alert")).toBeVisible();
  await check(page, "undo-failed", { phone: PHONE });
  await expect(page.getByText(/^Undone/)).toHaveCount(0);
  await button(page, "Keep").click();
  await expect(sheet(page).getByText(/^That could not be saved/)).toBeVisible();
  await page.unrouteAll();
  expect((await planned(claude, 2))[0]).toBe("barbell_squat");
  await page.goto("/");
  await expect(line(page, "Claude changed Friday")).toBeVisible();

  // Today does not depend on it.
  await page.route("**/unseen-agent-changes", (route) => route.fulfill({ status: 500, json: {} }));
  await page.reload();
  await expect(page.getByRole("button", { name: START })).toBeVisible();
  await expect(page.getByText("Claude changed Friday")).toHaveCount(0);
  await check(page, "line-failed", { phone: PHONE });
  await page.goto(`/plan/${planId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Three-day strength" })).toBeVisible();
  claude.close();
});
