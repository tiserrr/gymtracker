// Planning: create a plan on a computer, add two workouts, add Bench Press from the library and
// raise its sets from 3 to 4 (the workout's minutes go up), then undo that from History (they
// come back). On a phone, change the rest in the exercise's sheet, move with the arrows, make and
// split a superset. Both layouts pass an axe scan.
import { expect, type Page, test } from "@playwright/test";

import {
  apiDelete,
  apiPost,
  createExercise,
  expectNoAxeViolations,
  followPlan,
  planOf,
  signUp,
} from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

const minutesOf = (page: Page, workout: string) =>
  page.getByRole("region", { name: workout }).locator(".week-column__line");
/** A workout of the desktop's week, and its rows. */
const dayOf = (page: Page, index: number) => page.locator(".week-column").nth(index);
const ROW = ".week-item__open";

/** What the week calls its Monday now: on Mondays it adds "today". In the browser's time zone,
 * which a new account takes over. */
const mondayNow = async (page: Page) =>
  (await page.evaluate(() => new Date().getDay())) === 1 ? "Monday, today" : "Monday";

test("plan on a computer, undo from history, edit on a phone", async ({ page }) => {
  await signUp(page, "e2e-plan");

  // Today without a plan leads here.
  await page.getByRole("link", { name: "Build my own" }).click();
  await expect(page).toHaveURL(/\/plans$/);
  await page.getByRole("button", { name: "Create a plan" }).click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}$/);
  const planUrl = new URL(page.url()).pathname;

  // Two workouts.
  await page.getByRole("button", { name: "Add workout" }).click();
  await expect(page.getByRole("region", { name: "Workout 1" })).toBeVisible();
  await page.getByRole("button", { name: "Add workout" }).click();
  await expect(page.getByRole("region", { name: "Workout 2" })).toBeVisible();
  await page
    .getByRole("region", { name: "Workout 1" })
    .getByRole("button", { name: "Add exercise" })
    .click();

  // Search the library and add Bench Press to Workout 1.
  await page.getByRole("searchbox", { name: "Search exercises" }).fill("press");
  await page
    .getByRole("button", { name: /^Add .*Bench Press.* to Workout 1$/ })
    .first()
    .click();
  const day = page.getByRole("region", { name: "Workout 1" });
  // The selected row has arrows too, which name the exercise as well.
  const bench = day.locator(ROW).filter({ hasText: "Bench Press" });
  await expect(bench).toBeVisible();
  // The server's prediction for the new exercise (an empty workout has only its weekday).
  const monday = await mondayNow(page);
  await expect(minutesOf(page, "Workout 1")).toHaveText(new RegExp(`^${monday}\\. [1-9]\\d* min$`));
  const before = await minutesOf(page, "Workout 1").textContent();

  // Three sets to four: the minutes go up.
  await bench.click();
  const details = page.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: "Sets 3" }).click();
  await expect(details.getByRole("textbox", { name: "Sets" })).toBeFocused();
  await details.getByRole("button", { name: "More sets" }).click();
  await expect(details.getByRole("button", { name: "Sets 4" })).toBeVisible();
  await expect(minutesOf(page, "Workout 1")).not.toHaveText(before!);
  const after = await minutesOf(page, "Workout 1").textContent();
  const number = (line: string | null) => Number(/\d+/.exec(line!)![0]);
  expect(number(after)).toBeGreaterThan(number(before));
  await expectNoAxeViolations(page);

  // History: undo the set change, and the minutes come back.
  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Plan history" })).toBeVisible();
  // The newest change names what it touched: the bench press in Workout 1.
  await expect(page.getByText(/^You changed .*bench press.* in Workout 1/).first()).toBeVisible();
  await page.getByRole("button", { name: /^Undo: You changed .*bench press/ }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Undone." })).toBeVisible();
  await expect(page.getByText("You undid a change")).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("link", { name: "Back to plan" }).click();
  await expect(minutesOf(page, "Workout 1")).toHaveText(before!);

  // A phone: the same week as a page, and rest changed in the exercise's sheet.
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(planUrl);
  await expect(page.getByRole("heading", { level: 2, name: "Workout 1" })).toBeVisible();
  await expect(page.getByText(new RegExp(`^${monday}\\. About \\d+ minutes$`))).toBeVisible();
  await expectNoAxeViolations(page);
  const row = page.locator(".week-row button").filter({ hasText: "Bench Press" });
  await row.click();
  const sheet = page.getByRole("dialog", { name: "Workout 1" });
  await expect(sheet.getByRole("heading", { name: /Bench Press/ })).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "Rest" })).toHaveValue("1:30");
  await sheet.getByRole("button", { name: "More rest" }).click();
  await expect(sheet.getByRole("textbox", { name: "Rest" })).toHaveValue("1:45");
  await sheet.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await expectNoAxeViolations(page);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toBeFocused();
});

// The phone's Edit: the arrows move a row and keep the focus, two exercises become a superset
// that moves as one, Split makes them two again. What the phone made is there after a reload.
test("the phone's week: arrows and supersets", async ({ page }) => {
  await signUp(page, "e2e-arrows");
  await page.setViewportSize({ width: 390, height: 844 });
  await followPlan(
    page,
    planOf("Day A", [
      { exercise: "barbell_squat", sets: 2, reps: [6, 8], kg: "60", rest: 90 },
      { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
      { exercise: "plank", sets: 2, seconds: [40, 40], rest: 60 },
    ]),
  );
  await page.goto("/plan");
  const titles = page.locator(".week-row .row__title");
  await expect(titles).toHaveText(["Barbell Squat", "Face Pull", "Plank"]);
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("button", { name: "Move Barbell Squat up" })).toBeDisabled();
  await expectNoAxeViolations(page);

  // Two taps, one after the other, are two moves; at the end the focus goes to the other arrow.
  const down = page.getByRole("button", { name: "Move Barbell Squat down" });
  await down.click();
  await down.click();
  await expect(titles).toHaveText(["Face Pull", "Plank", "Barbell Squat"]);
  await expect(page.getByRole("button", { name: "Move Barbell Squat up" })).toBeFocused();

  await page.getByRole("button", { name: /^Face Pull/ }).click();
  await page.getByRole("button", { name: "Make a superset with Plank" }).click();
  await expect(page.getByRole("button", { name: "Split superset" })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "More rounds" }).click();
  await expect(page.getByRole("textbox", { name: "Rounds" })).toHaveValue("3");
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Move Face Pull + Plank down" }).click();
  await expect(titles).toHaveText(["Barbell Squat", "Face Pull", "Plank"]);
  await expect(page.getByText("Superset with Plank")).toBeVisible();
  await expect(page.getByText("3 × 40 s")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: /^Plank/ }).click();
  await page.getByRole("button", { name: "Split superset" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Face Pull/ })).toBeFocused();
  await expect(page.getByText("Superset with Plank")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Superset with Plank")).toBeVisible();
});

// Arrow keys move the selection, Alt+↑ moves an item, Delete removes it with an Undo note.
test("the week by keyboard: move, remove and undo", async ({ page }) => {
  await signUp(page, "e2e-keys");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.goto("/plan");
  const first = dayOf(page, 0).locator(ROW);
  await expect(first.first()).toContainText("Cat-Cow");
  await first.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(`${ROW}:focus`)).toContainText("Bird Dog");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(first.first()).toContainText("Bird Dog");
  await expect(page.locator(`${ROW}:focus`)).toContainText("Bird Dog");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(`${ROW}:focus`)).toContainText("Cat-Cow");
  await page.keyboard.press("Delete");
  await expect(page.getByRole("status").filter({ hasText: "Removed Cat-Cow" })).toBeVisible();
  await expect(dayOf(page, 1).locator(ROW).first()).toContainText("Bird Dog");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Put back." })).toBeVisible();
  await expect(dayOf(page, 1).locator(ROW).first()).toContainText("Cat-Cow");
});

// Copying an exercise with everything on it: "Copy to…" on a computer and on a phone, Option
// held while dragging, and Undo. A plain drag still moves.
test("copy an exercise to another workout, by menu and by Option-drag", async ({ page }) => {
  await signUp(page, "e2e-copy");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.goto("/plans");
  await page.locator(".plans-day__link").first().click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}/);
  const planUrl = new URL(page.url()).pathname;

  const firstDay = dayOf(page, 0);
  const secondDay = dayOf(page, 1);
  const secondName = (await secondDay.getAttribute("aria-label"))!;
  const source = firstDay.locator(ROW).first();
  // The reference plan starts with Cat-Cow (waiting for it waits for the library's names).
  const name = "Cat-Cow";
  await expect(source.locator(".week-item__name")).toHaveText(name);
  const secondCount = await secondDay.locator(ROW).count();

  // The menu in the details panel: the copy lands at the end of the other workout.
  await source.click();
  const details = page.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: "Copy to…" }).click();
  await page.getByRole("menuitem", { name: secondName }).click();
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expect(secondDay.locator(ROW)).toHaveCount(secondCount + 1);
  await expect(secondDay.locator(".week-item__name").last()).toHaveText(name);
  // The original stays.
  await expect(firstDay.locator(".week-item__name").first()).toHaveText(name);

  // Undo takes the copy away again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Put back." })).toBeVisible();
  await expect(secondDay.locator(ROW)).toHaveCount(secondCount);
  await expectNoAxeViolations(page); // after Undo: the note may not last as long as this takes

  // Option-drag copies to where it is dropped; the original stays.
  const target = secondDay.locator(".week-item").first();
  const option = async (alt: boolean) => {
    const data = await page.evaluateHandle(() => new DataTransfer());
    await source.locator("xpath=ancestor::li[1]").dispatchEvent("dragstart", { dataTransfer: data });
    await target.dispatchEvent("dragover", { dataTransfer: data, altKey: alt });
    await target.dispatchEvent("drop", { dataTransfer: data, altKey: alt });
  };
  const firstCount = await firstDay.locator(ROW).count();
  await option(true);
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expect(secondDay.locator(ROW)).toHaveCount(secondCount + 1);
  await expect(secondDay.locator(".week-item__name").first()).toHaveText(name);
  await expect(firstDay.locator(ROW)).toHaveCount(firstCount);

  // A plain drag still moves: the first workout loses it.
  await option(false);
  await expect(firstDay.locator(ROW)).toHaveCount(firstCount - 1);
  await expect(secondDay.locator(ROW)).toHaveCount(secondCount + 2);

  // A phone: "Copy to…" in the exercise's sheet.
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(planUrl);
  await page.locator(".week-row button").first().click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("button", { name: "Copy to…" }).click();
  await editor.getByRole("menuitem", { name: secondName }).click();
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expectNoAxeViolations(page);
});

// Weak signal: the server saves the copy, and its answer never comes.
test("a copy whose answer is lost is there once, without an error", async ({ page }) => {
  await signUp(page, "e2e-lost");
  await page.setViewportSize({ width: 390, height: 844 });
  const dayA = planOf("Day A", [
    { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
  ]);
  const dayB = planOf("Day B", [{ exercise: "plank", sets: 2, seconds: [40, 40], rest: 60 }]);
  await followPlan(page, { ...dayA, workouts: [...dayA.workouts, ...dayB.workouts] });
  await page.goto("/plan");
  const titles = page.locator(".week-row .row__title");
  await expect(titles).toHaveText(["Face Pull", "Plank"]);

  const statuses: number[] = [];
  await page.route("**/api/v1/plans/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const answer = await route.fetch();
    statuses.push(answer.status());
    // The first time the server has saved it, and the phone does not hear of it.
    return statuses.length === 1 ? route.abort("connectionreset") : route.fulfill({ response: answer });
  });
  const copy = async () => {
    await titles.first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Copy to…" }).click();
    await sheet.getByRole("menuitem", { name: "Day B" }).click();
    await sheet.getByRole("button", { name: "Close" }).click();
  };
  await copy();
  await expect.poll(() => statuses).toEqual([200, 200]);
  await expect(titles).toHaveText(["Face Pull", "Plank", "Face Pull"]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(titles).toHaveText(["Face Pull", "Plank", "Face Pull"]);

  // Again, on purpose: one more.
  await copy();
  await expect.poll(() => statuses).toEqual([200, 200, 200]);
  await page.reload();
  await expect(titles).toHaveText(["Face Pull", "Plank", "Face Pull", "Face Pull"]);
});

// The same without any answer at first: the change belongs to the plan, not to the open screen.
test("a copy not known to be saved is there after a visit to Today, once per press", async ({
  page,
}) => {
  test.setTimeout(120_000); // the app's own pause before it asks again
  await signUp(page, "e2e-unknown");
  await page.setViewportSize({ width: 390, height: 844 });
  const dayA = planOf("Day A", [
    { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
  ]);
  const dayB = planOf("Day B", [{ exercise: "plank", sets: 2, seconds: [40, 40], rest: 60 }]);
  await followPlan(page, { ...dayA, workouts: [...dayA.workouts, ...dayB.workouts] });
  await page.goto("/plan");
  const titles = page.locator(".week-row .row__title");
  await expect(titles).toHaveText(["Face Pull", "Plank"]);

  let signal: "all" | "reads" | "none" = "reads";
  await page.route("**/api/v1/plans/*", async (route) => {
    const reads = route.request().method() === "GET";
    if (signal === "all" || (signal === "reads" && reads)) return route.fallback();
    return route.abort("connectionreset");
  });
  const copy = async () => {
    await titles.first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Copy to…" }).click();
    await sheet.getByRole("menuitem", { name: "Day B" }).click();
    await sheet.getByRole("button", { name: "Close" }).click();
  };
  const nav = page.getByRole("navigation");
  await copy();
  await expect(page.getByRole("alert")).toContainText("it is not known yet");
  await expectNoAxeViolations(page);

  const read = page.waitForResponse(
    (answer) => /\/plans\/[0-9a-f-]{36}$/.test(answer.url()) && answer.request().method() === "GET",
  );
  await nav.getByRole("link", { name: "Today" }).click();
  await read;
  signal = "none"; // the week shows what Today's read left
  await nav.getByRole("link", { name: "Plan" }).click();
  await expect(titles).toHaveText(["Face Pull", "Plank", "Face Pull"]);
  await expect(page.getByRole("alert")).toContainText("it is not known yet");

  // Made again on purpose, then signal comes back: nobody has to do anything.
  await copy();
  signal = "all";
  await expect(page.getByRole("alert")).toHaveCount(0, { timeout: 70_000 });
  await page.reload();
  await expect(titles).toHaveText(["Face Pull", "Plank", "Face Pull", "Face Pull"]);
});

test("follow another plan: Today offers its workout", async ({ page }) => {
  await signUp(page, "e2e-follow");
  await page.setViewportSize({ width: 390, height: 844 });
  await followPlan(
    page,
    planOf("Invented first day", [
      { exercise: "barbell_squat", sets: 2, reps: [6, 8], kg: "60", rest: 90 },
    ]),
  );
  await apiPost(page, "/api/v1/plans/import", {
    document: {
      ...planOf("Invented second day", [
        { exercise: "face_pull", sets: 2, reps: [12, 15], kg: "20", rest: 60 },
      ]),
      name: "Invented other plan",
    },
  });

  await page.goto("/plans");
  await page.getByRole("button", { name: "More for Invented other plan" }).click();
  const followed = page.waitForResponse("**/activate"); // leaving before it would cut it off
  await page.getByRole("menuitem", { name: "Follow this plan" }).click();
  await followed;
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Invented second day");
});

// Review Focus 2: the plan still names the exercise, by its id made readable, not by the id.
test("an exercise deleted from the library keeps a readable name in the week", async ({ page }) => {
  await signUp(page, "e2e-gone");
  await page.setViewportSize({ width: 390, height: 844 });
  const slug = await createExercise(page, { name: "Invented hinge", equipment: "dumbbell" });
  await followPlan(
    page,
    planOf("Day A", [{ exercise: slug, sets: 2, reps: [8, 8], kg: "20", rest: 60 }]),
  );
  await page.goto("/plan");
  const title = page.locator(".week-row .row__title");
  await expect(title).toHaveText(["Invented hinge"]);

  await apiDelete(page, `/api/v1/exercises/${slug}`);
  await page.reload();
  const words = slug.replace(/[_-]+/g, " ");
  await expect(title).toHaveText([words.charAt(0).toUpperCase() + words.slice(1)]);
});
