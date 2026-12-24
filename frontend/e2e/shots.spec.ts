// Pictures of the states that have no approved picture (`extra-*`): failures, other sizes, large
// text and long names, to look at by eye. The approved screens are in `all-screens.spec.ts`. Not
// part of `make e2e`: it runs only when SHOTS_DIR names a folder for the pictures, e.g.
//
//   SHOTS_DIR=/some/folder pnpm exec playwright test shots --project chromium --no-deps
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { apiPost, planOf, settle, textSize } from "./helpers";
import {
  activate,
  BENCH,
  closeView,
  day,
  dayB,
  DIR,
  hideDemoLine,
  loseSignal,
  newDemo,
  open,
  openDemo,
  openWeek,
  PHONE,
  photosDrawn,
  pictureSize,
  pictureWeek,
  plansWithHistory,
  patchPlan,
  setDone,
  setUp,
  showToday,
  still,
  todayAs,
  weekPlan,
} from "./screens";

test.skip(!DIR, "Set SHOTS_DIR to take the pictures.");
test.describe.configure({ mode: "serial" });

async function shot(page: Page, name: string) {
  await still(page);
  await page.screenshot({ path: join(DIR!, `${name}.png`) });
}

// The first day on the small phones.
test("today without a plan", async ({ browser }) => {
  const page = await open(browser, "new-account-phone");
  await setUp(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Your first plate is waiting" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await shot(page, "extra-new-account-small-phone");
  await page.setViewportSize({ width: 360, height: 640 });
  await shot(page, "extra-new-account-360x640-phone");
  await page.context().close();
});

test("today without signal", async ({ browser }) => {
  const desktop = await openDemo(browser, "extra-today-offline-desktop", pictureSize("today-desktop"));
  await showToday(desktop, "today");
  await loseSignal(desktop);
  await shot(desktop, "extra-today-offline-desktop");
  await desktop.context().close();

  // A later day: what was kept is yesterday's, so no workout is today's.
  const page = await openDemo(browser, "extra-choose-workout-offline-phone", PHONE);
  await page.clock.install();
  await page.goto("/");
  await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
  await photosDrawn(page);
  await page.route("**/api/v1/**", (r) => r.abort());
  await page.clock.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.clock.runFor(60_000);
  await expect(page.getByRole("heading", { name: "Choose a workout" })).toBeVisible();
  await shot(page, "extra-choose-workout-offline-phone");
  await page.context().close();
});

test("today at other sizes", async ({ browser }) => {
  const sizes = [
    ["extra-today-360x720-phone", { width: 360, height: 720 }],
    ["extra-today-1000", { width: 1000, height: 1400 }],
    ["extra-today-1180-desktop", { width: 1180, height: 1175 }],
  ] as const;
  for (const [name, size] of sizes) {
    const page = await openDemo(browser, name, size);
    await showToday(page, "today");
    await shot(page, name);
    await page.context().close();
  }

  // The pictures' short workout names, so the desktop's head can be compared like for like.
  const short = await openDemo(browser, "extra-today-short-names-desktop", pictureSize("today-desktop"));
  await todayAs(short, "today", true); // so that it is "Day B" whatever the weekday
  await short.goto("/");
  await expect(short.getByRole("heading", { level: 1, name: "Day B", exact: true })).toBeVisible();
  await expect(short.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(short);
  await shot(short, "extra-today-short-names-desktop");
  await short.context().close();

  // A browser's text size at 200%. A root font size would not move the `em` media queries.
  const page = await openDemo(browser, "extra-today-large-text-phone", PHONE);
  await showToday(page, "today");
  await textSize(page, 200);
  await shot(page, "extra-today-large-text-phone");
  await page.context().close();

});

test("today when something fails", async ({ browser }) => {
  for (const name of ["extra-figures-failed-phone", "extra-figures-failed-desktop"]) {
    const size = name.endsWith("desktop") ? pictureSize("today-desktop") : PHONE;
    const page = await openDemo(browser, name, size);
    await page.route("**/api/v1/progress/board*", (r) => r.fulfill({ status: 500 }));
    await todayAs(page, "today");
    await page.goto("/");
    await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 30_000 });
    await photosDrawn(page);
    await shot(page, name);
    await page.context().close();
  }

  // Start fails when this phone cannot store the new workout.
  const page = await openDemo(browser, "extra-start-failed-phone", PHONE);
  await showToday(page, "today");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /start/i })).toBeVisible();
  await shot(page, "extra-start-failed-phone");
  await page.context().close();

  const fresh = await open(browser, "extra-sample-failed-phone", undefined, PHONE);
  await setUp(fresh);
  await fresh.route("**/api/v1/plans/**", (r) =>
    r.request().method() === "POST" ? r.fulfill({ status: 500 }) : r.continue(),
  );
  await fresh.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(fresh.getByRole("alert")).toBeVisible();
  await shot(fresh, "extra-sample-failed-phone");
  await fresh.context().close();
});

test("today with a workout going on, and an empty one", async ({ browser }) => {
  // The server never hears of this workout, so the demo stays as it was for other shots.
  const page = await openDemo(browser, "extra-resume-phone", PHONE);
  await page.route("**/api/v1/sync", (r) => r.abort());
  await showToday(page, "today");
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(setDone(page)).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(page);
  await shot(page, "extra-resume-phone");
  await page.context().close();

  const empty = await open(browser, "extra-empty-workout-phone", undefined, PHONE);
  await setUp(empty);
  await activate(empty, planOf("Invented empty day", []));
  await empty.goto("/");
  await expect(empty.getByRole("link", { name: "Open the plan" })).toBeVisible();
  await shot(empty, "extra-empty-workout-phone");
  await empty.context().close();
});

/** Deletes the followed plan; the workouts done under it stay. */
async function deletePlan(page: Page, planId?: string) {
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  const id =
    planId ??
    ((await (await page.request.get("/api/v1/today")).json()) as { plan_id: string }).plan_id;
  const response = await page.request.delete(`/api/v1/plans/${id}`, {
    headers: { "X-CSRF-Token": me.csrf_token },
  });
  expect(response.ok()).toBe(true);
}

test("today with history and no plan", async ({ browser }) => {
  // A demo of its own: its plan is deleted.
  const cookies = await newDemo(browser);
  const sizes = [
    ["extra-choose-plan-phone", PHONE],
    ["extra-choose-plan-desktop", pictureSize("today-desktop")],
    ["extra-choose-plan-360x720-phone", { width: 360, height: 720 }],
  ] as const;
  const owner = await open(browser, "today-phone", cookies);
  await deletePlan(owner);
  for (const [name, size] of sizes) {
    const page = await open(browser, name, cookies, size);
    await hideDemoLine(page);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: "Choose a plan to follow" }),
    ).toBeVisible();
    await shot(page, name);
    await page.context().close();
  }

  // A workout going on whose plan is gone: a third button under the plate.
  const page = await open(browser, "extra-choose-plan-resume-360x780-phone", cookies, {
    width: 360,
    height: 780,
  });
  await hideDemoLine(page);
  const planId = await activate(page, dayB);
  await page.goto("/");
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(setDone(page)).toBeVisible();
  await expect.poll(async () => activeSession(page)).not.toBeNull();
  await deletePlan(page, planId);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "Choose a plan to follow" }),
  ).toBeVisible();
  await shot(page, "extra-choose-plan-resume-360x780-phone");
  // A lower phone, where the three buttons reach the words under the plate.
  await page.setViewportSize({ width: 360, height: 720 });
  await shot(page, "extra-choose-plan-resume-360x720-phone");
  await page.context().close();
  await owner.context().close();
});

const activeSession = async (page: Page) =>
  ((await (await page.request.get("/api/v1/today")).json()) as { active_session_id: string | null })
    .active_session_id;

test("a plan's undo conflict, its settings, long names and large text", async ({ browser }) => {
  const { page, planId, items } = await plansWithHistory(browser);
  // States without a picture: the undo conflict, the settings sheet, long names at 200% text.
  await patchPlan(page, planId, [{ op: "update", id: items[2]!.id, fields: { cues: "Slow" } }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/plan/${planId}/history`);
  await page.getByRole("button", { name: /^Undo/ }).nth(2).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await settle(page);
  await shot(page, "extra-undo-conflict-phone");
  await page.keyboard.press("Escape");
  await page.goto(`/plan/${planId}`);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Plan settings" }).click();
  await settle(page);
  await shot(page, "extra-plan-settings-phone");

  await apiPost(page, "/api/v1/plans/import", {
    document: weekPlan("Whole body strength and conditioning for the winter weeks, long", [
      day("First day, paused squats and close grip bench press", 0, "", ["barbell_squat"]),
    ]),
  });
  await page.goto("/plans");
  await page.getByRole("button", { name: /^More for Three/ }).click();
  await shot(page, "extra-plans-menu-phone");
  await page.keyboard.press("Escape");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.screenshot({ path: join(DIR!, "extra-plans-large-text-phone.png"), fullPage: true });
  await page.context().close();
});

test("the plan's week: an exercise's details, editing, supersets and long names", async ({
  browser,
}) => {
  const page = await open(browser, "week-phone");
  await setUp(page);
  const planId = await activate(page, pictureWeek() as ReturnType<typeof planOf>);
  const week = (name: string) => openWeek(browser, page.context(), planId, name);

  const phone = await week("week-phone");
  await phone.getByRole("button", { name: /^Romanian Deadlift/ }).click();
  await settle(phone);
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await phone.getByRole("dialog").screenshot({ path: join(DIR!, "extra-exercise-details-phone.png") });
  await phone.getByRole("button", { name: "Close" }).click();
  await phone.getByRole("button", { name: "Edit" }).click();
  await shot(phone, "extra-week-edit-phone");
  await phone.setViewportSize({ width: 390, height: 2600 });
  await shot(phone, "extra-week-edit-whole-phone");
  await phone.setViewportSize({ width: 390, height: 844 });

  // A superset of the face pull and the lateral raise, made as a person does it.
  await phone.getByRole("button", { name: /^Face Pull/ }).click();
  await phone.getByRole("button", { name: /^Make a superset with/ }).click();
  await expect(phone.getByRole("button", { name: "Split superset" })).toBeVisible();
  await settle(phone);
  await shot(phone, "extra-superset-phone");
  await phone.getByRole("button", { name: "Close" }).click();
  await phone.getByRole("button", { name: "Done" }).click();
  await settle(phone);
  await shot(phone, "extra-week-superset-phone");

  // One squat set set apart from the others.
  await phone.getByRole("button", { name: /^Barbell Squat/ }).click();
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await phone.getByRole("group", { name: /Set 1/ }).getByLabel("Most reps").fill("12");
  await phone.keyboard.press("Tab");
  await expect(phone.getByRole("button", { name: /Different in each set/ })).toBeVisible();
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await settle(phone);
  await shot(phone, "extra-different-sets-phone");
  await closeView(phone);

  const desktop = await week("week-desktop");
  await desktop.getByRole("button", { name: /^Sets/ }).click();
  await desktop.getByRole("button", { name: /^Move .* down$/ }).click();
  await shot(desktop, "extra-week-arrows-desktop");
  await closeView(desktop);

  // Long names with text at 200%, on the smallest phone and at 1100.
  const long = weekPlan("Whole body strength and conditioning for the winter weeks, long", [
    day("First day, paused squats and close grip bench press", 0, "", ["barbell_squat", BENCH]),
    day("Second day", 2, "", ["romanian_deadlift"]),
    day("Third day", 3, "", ["plank"]),
    day("Fourth day", 5, "", ["leg_press"]),
  ]);
  const longId = await activate(page, long as ReturnType<typeof planOf>);
  for (const [name, size] of [
    ["extra-week-long-phone", { width: 375, height: 812 }],
    ["extra-week-long-desktop", { width: 1100, height: 900 }],
  ] as const) {
    const view = await open(browser, name, page.context(), size);
    await view.goto(`/plan/${longId}`);
    // In the week: on a computer the library has it too.
    await expect(view.locator("[data-item-id]", { hasText: "Romanian Deadlift" })).toBeVisible();
    await photosDrawn(view);
    if (name.endsWith("phone")) {
      await view.getByRole("button", { name: "Edit" }).click();
      await view.addStyleTag({ content: "html { font-size: 200% }" });
    }
    await view.screenshot({ path: join(DIR!, `${name}.png`), fullPage: true });
    if (name.endsWith("phone")) {
      await view.getByRole("button", { name: /^Romanian Deadlift/ }).click();
      await settle(view);
      await shot(view, "extra-exercise-large-text-phone");
    }
    await view.context().close();
  }
  await page.context().close();
});
