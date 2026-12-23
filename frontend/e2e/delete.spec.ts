// On a phone, in a demo: delete a workout from its sheet on the Wall and a plan from Plans. Each
// asks first; the workout's stack stays gone, the plan's logged workouts stay, and Today then has
// no plan.
import { expect, test } from "@playwright/test";

import { expectNoAxeViolations, expectStillAndAccessible } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("delete a workout and a plan, after confirming", async ({ page }) => {
  // Seeding a demo and several axe scans: more than the default 30 s while other tests run.
  test.slow();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  // Seeding a demo takes a second or two, longer when the e2e tests run in parallel.
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  await page.goto("/progress?view=wall&period=4w");
  const stacks = page.getByRole("button", { name: /^Day [A-C].*, \d+ sets/ });
  await expect(stacks.first()).toBeVisible();
  const count = await stacks.count();
  const label = (await stacks.last().getAttribute("aria-label"))!;
  await stacks.last().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Delete this workout" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Keep" })).toBeFocused();
  await expectStillAndAccessible(page);
  await dialog.getByRole("button", { name: "Delete workout" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted" })).toBeFocused();
  await expect(sheet).toHaveCount(0);
  await expect(stacks).toHaveCount(count - 1);
  await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  await page.reload();
  await expect(stacks).toHaveCount(count - 1);
  await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);

  await page.goto("/plans");
  await page.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(dialog).toContainText("You follow this plan");
  await expectNoAxeViolations(page);
  await dialog.getByRole("button", { name: "Delete plan" }).click();
  await expect(page.getByRole("heading", { name: "No plan yet" })).toBeVisible();

  await page.goto("/progress?view=wall&period=4w"); // the logged workouts stay
  await expect(stacks).toHaveCount(count - 1);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Build my own" })).toBeVisible();
});
