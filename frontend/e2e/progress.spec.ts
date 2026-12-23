// Progress on a computer: start a demo (12 weeks of invented history). Strength says how much
// stronger, a lift in the list has its own line with a table and a keyboard, the views and the
// period are in the address, and axe passes. Then switch units to lb in Settings: the chart and
// the Lift stepper of a workout show lb.
import { expect, type Page, test } from "@playwright/test";

import { expectLift, expectNoAxeViolations, skipExercises, startFromOtherDay } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

const DAY_A = "Day A: squat and push";

async function openSquat(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await page.getByRole("navigation", { name: "Lifts" }).getByRole("link", { name: /^Barbell Squat/ }).click();
  await expect(page.getByRole("heading", { level: 2, name: /^Barbell Squat, .*(kg|lb)$/ })).toBeVisible();
}

test("a demo's strength: overall, a lift, table, keyboard, views and pounds", async ({ page }) => {
  // Seeding a demo and several axe scans: more than the default 30 s while other tests run.
  test.slow();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  // Seeding a demo takes a second or two, longer when the e2e tests run in parallel.
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  // All lifts: the percent, its line, what improved and the summary lift's sessions.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" }).click();
  await expect(page.getByRole("heading", { level: 2, name: /^(\d+% (stronger|down)|Level)$/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /^How much stronger, week by week\./ })).toBeVisible();
  await expect(page.getByRole("table", { name: "Recent sessions" })).toBeVisible();
  await expectNoAxeViolations(page);

  await openSquat(page);
  const chart = page.getByRole("img", { name: /^Barbell Squat: Estimated max\./ });
  await expect(chart).toBeVisible();
  await expect(chart.locator("circle.chart__point.record").first()).toBeVisible();
  await expectNoAxeViolations(page);

  // The keyboard walks the points; the tooltip follows.
  await chart.focus();
  const tooltip = page.getByTestId("chart-tooltip");
  await expect(tooltip).toContainText(" kg");
  const newest = await tooltip.textContent();
  await page.keyboard.press("ArrowLeft");
  await expect(tooltip).not.toHaveText(newest!);

  // Another measure, then the table view of the same points.
  await page.getByRole("radio", { name: "Heaviest" }).click();
  await expect(page.getByRole("img", { name: /^Barbell Squat: Heaviest set\./ })).toBeVisible();
  await page.getByRole("button", { name: "Show as table" }).click();
  const table = page.getByRole("table", { name: "Barbell Squat: Heaviest set" });
  expect(await table.getByRole("row").count()).toBeGreaterThan(10);
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Show as chart" }).click();

  // The view and the period are in the address; Back returns.
  await page.getByRole("button", { name: "Period: 12 weeks" }).click();
  await page.getByRole("menuitemradio", { name: "4 weeks" }).click();
  await expect(page).toHaveURL(/period=4w/);
  await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Wall" }).click();
  await expect(page.getByText("Coming with the next update")).toBeVisible();
  await expect(page).toHaveURL(/view=wall.*period=4w.*lift=barbell_squat/);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 2, name: /^Barbell Squat, / })).toBeVisible();

  // Settings: pounds.
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("radio", { name: "lb" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();

  // The chart now speaks pounds.
  await openSquat(page);
  await expect(page.getByRole("heading", { level: 2, name: /^Barbell Squat, .* lb$/ })).toBeVisible();
  await page.getByRole("img", { name: /^Barbell Squat: Estimated max\./ }).focus();
  await expect(page.getByTestId("chart-tooltip")).toContainText(" lb");

  // And so does the Lift stepper: start Day A and skip its six mobility exercises.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  await startFromOtherDay(page, DAY_A);
  await expectLift(page);
  await skipExercises(page, 6);
  await expect(page.getByText("Warm-up 1 of 2")).toBeVisible();
  await expect(page.locator(".stepper__value").first()).toContainText("lb");
});
