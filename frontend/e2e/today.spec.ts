// Today on a phone (spec redesign §3, picture today-other-day-phone): a new account takes the
// sample plan, which it follows from today. Other day lists the plan's three workouts with the
// one Today shows ticked; choosing another starts that workout, not Today's.
import { devices, expect, test } from "@playwright/test";

import { expectLift, expectNoAxeViolations, signUp } from "./helpers";

test.use({ ...devices["Pixel 7"] });

const WORKOUTS = ["Day A: squat and push", "Day B: hinge and press", "Day C: pull and legs"];

test("the first day: the plate stands clear of the buttons, also on a small phone", async ({
  page,
}) => {
  await signUp(page, "e2e-first-day");
  const title = page.getByRole("heading", { level: 1, name: "Your first plate is waiting" });
  await expect(title).toBeVisible();
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    await page.setViewportSize(viewport);
    const dock = page.locator(".today__dock");
    await expect(dock.getByRole("button", { name: "Use the sample plan" })).toBeInViewport({
      ratio: 1,
    });
    await expect(dock.getByRole("link", { name: "Build my own" })).toBeInViewport({ ratio: 1 });
    const plate = (await page.getByRole("img", { name: /^First workout plate/ }).boundingBox())!;
    const buttons = (await dock.boundingBox())!;
    expect(plate.y + plate.height).toBeLessThan(buttons.y);
  }
  await expectNoAxeViolations(page);
});

test("a new account picks another day and starts it", async ({ page }) => {
  await signUp(page, "e2e-today");
  await page.getByRole("button", { name: "Use the sample plan" }).click();

  // Whatever the weekday, Today names one of the plan's workouts, and Start is in view.
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(new RegExp(WORKOUTS.map((w) => w.split(":")[0]).join("|")));
  // On the phone and the small phone, without scrolling.
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    await page.setViewportSize(viewport);
    await expect(page.locator(".today__dock").getByRole("button")).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole("list", { name: "In this workout" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole("button", { name: "Other day" }).click();
  const sheet = page.getByRole("dialog", { name: "Other day" });
  const rows = sheet.getByRole("button", { name: /^Day / });
  await expect(rows).toHaveCount(3);
  for (const name of WORKOUTS) {
    await expect(sheet.getByRole("button", { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  // The workout Today shows is ticked; every row says how long it takes.
  const current = sheet.locator('[aria-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(rows.first()).toContainText(/\d+ minutes/);
  await expectNoAxeViolations(page);

  // Choose one that is not Today's.
  const other = sheet.locator("button.row:not([aria-current])").first();
  const chosen = (await other.locator(".row__title").textContent())!;
  await other.click();
  await expect(page).toHaveURL(/\/workout\/[0-9a-f-]{36}$/);
  await expectLift(page);

  // The workout on the device is the one chosen; back on Today it is the one to resume.
  await page.goto("/");
  await expect(title).toHaveText(chosen);
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
});
