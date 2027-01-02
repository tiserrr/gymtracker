// Today on a phone (spec redesign §3, picture today-other-day-phone): a new account takes the
// sample plan, which it follows from today. Other day lists the plan's three workouts with the
// one Today shows ticked; choosing another starts that workout, not Today's.
import { devices, expect, test } from "@playwright/test";

import {
  comeBack,
  expectLift,
  expectNoAxeViolations,
  expectStillAndAccessible,
  followPlan,
  planOf,
  signUp,
} from "./helpers";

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
    const dock = page.locator(".today__dock");
    // On a day off the next workout is shown, and the button says Start it now.
    for (const name of ["Adjust", /^Start (workout|it now)$/]) {
      await expect(dock.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
    }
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

// The demo has the history that a new account lacks: every section of Today at once.
test("the demo's Today has every section, on a desktop and on a phone", async ({ page }) => {
  test.slow(); // seeding a demo takes a while when the tests run side by side
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const part of [
      ".today__plate",
      ".today__exercises",
      ".today__nearly",
      ".today__weeks",
      ".today__won",
    ]) {
      await expect(page.locator(part), `${part} at ${viewport.width}`).toBeVisible();
    }
    await expectStillAndAccessible(page);
  }
});

test("a plan changed in another tab: the new workout is there on coming back", async ({
  context,
  page,
}) => {
  await signUp(page, "e2e-two-tabs-plan");
  await followPlan(
    page,
    planOf("Invented day", [
      { exercise: "barbell_squat", sets: 2, reps: [6, 8], kg: "60", rest: 90 },
      { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
    ]),
  );
  const list = page.getByRole("list", { name: "In this workout" });
  await expect(list).toContainText("Face Pull");

  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  await other.goto("/plan");
  const row = other.locator(".week-item__open").filter({ hasText: "Face Pull" });
  await row.focus();
  // The note shows at once; what the first tab can hear of is the change the server has.
  const saved = other.waitForResponse((answer) => answer.request().method() === "PATCH");
  await other.keyboard.press("Delete");
  await expect(other.getByRole("status").filter({ hasText: "Removed Face Pull" })).toBeVisible();
  expect((await saved).status()).toBe(200);

  await page.bringToFront();
  const asked = page.waitForResponse("**/api/v1/today"); // the app did come back
  await comeBack(page);
  await asked;
  await expect(list).not.toContainText("Face Pull");
  await expect(list).toContainText("Barbell Squat");
});
