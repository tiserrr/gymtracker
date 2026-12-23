// On a phone, in a demo: delete a workout from Progress and a plan from Plans. Each asks first;
// the weeks still show the demo's whole history, and Today then has no plan.
import { expect, test } from "@playwright/test";

import { expectNoAxeViolations } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("delete a workout and a plan, after confirming", async ({ page }) => {
  // Seeding a demo and several axe scans: more than the default 30 s while other tests run.
  test.slow();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  // Seeding a demo takes a second or two, longer when the e2e tests run in parallel.
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  await page.goto("/progress");
  await expect(page.getByRole("table", { name: /Workouts done/ }).getByRole("row")).toHaveCount(9);
  const remove = page.getByRole("button", { name: /^Delete Day/ });
  await expect(remove).toHaveCount(10);
  const label = (await remove.first().getAttribute("aria-label"))!;
  await remove.first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Keep" })).toBeFocused();
  await expectNoAxeViolations(page);
  await dialog.getByRole("button", { name: "Delete workout" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted" })).toBeFocused();
  await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  await page.reload();
  await expect(remove).toHaveCount(10); // an older one moved up
  await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);

  await page.goto("/plans");
  await page.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(dialog).toContainText("You follow this plan");
  await expectNoAxeViolations(page);
  await dialog.getByRole("button", { name: "Delete plan" }).click();
  await expect(page.getByRole("heading", { name: "No plan yet" })).toBeVisible();

  await page.goto("/progress"); // the logged workouts stay
  await expect(remove).toHaveCount(10);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Build my own" })).toBeVisible();
});
