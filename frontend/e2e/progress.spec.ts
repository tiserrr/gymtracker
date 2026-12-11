// Progress on a computer: start a demo (12 weeks of invented history), open the squat (its main
// lift) from Progress, and its chart has a point for every session (30 or more). The table view
// shows the same sessions, the keyboard moves the tooltip, and axe passes. Then switch units to
// lb in Settings: the chart's axis and tooltip and the Lift stepper of a workout show lb.
import { expect, type Page, test } from "@playwright/test";

import { expectNoAxeViolations } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

const DAY_A = "Day A: squat and push";

async function openSquat(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await page.getByRole("link", { name: /^Barbell Squat/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeVisible();
}

test("a demo's main lift: chart, table, keyboard and pounds", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  // Seeding a demo takes a second or two, longer when the e2e tests run in parallel.
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  // Progress: the weeks and the trained exercises.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" }).click();
  await expect(page.getByRole("table", { name: /Workouts done against planned/ })).toBeVisible();
  await expect(page.getByRole("table", { name: /Workouts done/ }).getByRole("row")).toHaveCount(9);
  await expectNoAxeViolations(page);

  await openSquat(page);
  const chart = page.getByRole("img", { name: /^Barbell Squat: Heaviest set\./ });
  await expect(chart).toBeVisible();
  expect(await page.locator("circle.chart__point").count()).toBeGreaterThanOrEqual(30);
  await expect(page.locator("circle.chart__point.record").first()).toBeVisible();
  await expect(page.getByText(/^[\d.,]+ kg (more|less) than in \w+/)).toBeVisible();
  await expectNoAxeViolations(page);

  // The keyboard walks the points; the tooltip follows.
  await chart.focus();
  const tooltip = page.getByTestId("chart-tooltip");
  await expect(tooltip).toContainText(" kg");
  const newest = await tooltip.textContent();
  await page.keyboard.press("ArrowLeft");
  await expect(tooltip).not.toHaveText(newest!);

  // Another measure, then the table view of the same points.
  await page.getByRole("button", { name: "Estimated max" }).click();
  await expect(page.getByRole("img", { name: /^Barbell Squat: Estimated max\./ })).toBeVisible();
  const points = await page.locator("circle.chart__point").count();
  await page.getByRole("button", { name: "Show as table" }).click();
  const table = page.getByRole("table", { name: /Barbell Squat: Estimated max/ });
  await expect(table.getByRole("row")).toHaveCount(points + 1);
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Show as chart" }).click();
  await expect(page.getByRole("img", { name: /^Barbell Squat: Estimated max\./ })).toBeVisible();

  // Settings: pounds.
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("radio", { name: "lb" }).check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();

  // The chart now speaks pounds.
  await openSquat(page);
  await expect(page.getByText("Heaviest set (lb)")).toBeVisible();
  await page.getByRole("img", { name: /^Barbell Squat: Heaviest set\./ }).focus();
  await expect(page.getByTestId("chart-tooltip")).toContainText(" lb");
  await expect(page.getByText(/^[\d.,]+ lb (more|less) than in \w+/)).toBeVisible();

  // And so does the Lift stepper: start Day A and skip its six mobility exercises.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  const title = await page.getByRole("heading", { level: 1 }).textContent();
  if (title === DAY_A && (await page.getByRole("button", { name: "Start workout" }).isVisible())) {
    await page.getByRole("button", { name: "Start workout" }).click();
  } else {
    await page.getByRole("button", { name: "Start another workout" }).click();
    await page.getByRole("button", { name: `Start ${DAY_A}` }).click();
  }
  await expect(page.getByRole("heading", { name: "Lift" })).toBeVisible();
  for (let i = 0; i < 6; i++) {
    const change = page.locator("details.workout__change");
    if (!(await change.evaluate((d: HTMLDetailsElement) => d.open))) {
      await page.getByText("Change this exercise").click();
    }
    await page.getByRole("button", { name: "Skip exercise" }).click();
  }
  await expect(page.getByText("Warm-up 1 of 2")).toBeVisible();
  await expect(page.locator(".stepper__value").first()).toContainText("lb");
});
