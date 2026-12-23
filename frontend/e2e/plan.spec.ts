// Planning: create a plan on a computer, add two workouts, add Bench Press from the library and
// raise its sets from 3 to 4 (the workout's minutes go up), then undo that from History (they
// come back). On a phone, edit the rest in the item editor. Both layouts pass an axe scan.
import { expect, type Page, test } from "@playwright/test";

import { expectNoAxeViolations, signUp } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

const minutesOf = (page: Page, workout: string) =>
  page.getByRole("region", { name: workout }).locator(".day__head .num");

test("plan on a computer, undo from history, edit on a phone", async ({ page }) => {
  await signUp(page, "e2e-plan");

  // Today without a plan leads here.
  await page.getByRole("link", { name: "Create your first plan" }).click();
  await expect(page).toHaveURL(/\/plan$/);
  await page.getByRole("button", { name: "Create a plan" }).click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}$/);
  const planUrl = new URL(page.url()).pathname;

  // Two workouts.
  await page.getByRole("button", { name: "Add workout" }).click();
  await expect(page.getByRole("region", { name: "Workout 1" })).toBeVisible();
  await page.getByRole("button", { name: "Add workout" }).click();
  await expect(page.getByRole("region", { name: "Workout 2" })).toBeVisible();
  await page.getByRole("region", { name: "Workout 1" }).getByRole("button").first().click();

  // Search the library and add Bench Press to Workout 1.
  await page.getByRole("searchbox", { name: "Search exercises" }).fill("press");
  await page
    .getByRole("button", { name: /^Add .*Bench Press.* to Workout 1$/ })
    .first()
    .click();
  const day = page.getByRole("region", { name: "Workout 1" });
  await expect(day.getByRole("button", { name: /Bench Press/ })).toBeVisible();
  // The server's prediction for the new exercise (an empty workout reads "0 min").
  await expect(minutesOf(page, "Workout 1")).toHaveText(/^[1-9]\d* min$/);
  const before = await minutesOf(page, "Workout 1").textContent();

  // Three sets to four: the minutes go up.
  await day.getByRole("button", { name: /Bench Press/ }).click();
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details.locator(".adjuster").first()).toContainText("3");
  await details.getByRole("button", { name: "More sets" }).click();
  await expect(details.locator(".adjuster").first()).toContainText("4");
  await expect(minutesOf(page, "Workout 1")).not.toHaveText(before!);
  const after = await minutesOf(page, "Workout 1").textContent();
  expect(parseInt(after!)).toBeGreaterThan(parseInt(before!));
  await expectNoAxeViolations(page);

  // History: undo the set change, and the minutes come back.
  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Plan history" })).toBeVisible();
  // The newest change names what it touched: the bench press in Workout 1.
  await expect(page.getByText(/^You changed .*Bench Press.* in Workout 1/).first()).toBeVisible();
  await page.getByRole("button", { name: /^Undo: You changed .*Bench Press/ }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Undone." })).toBeVisible();
  await expect(page.getByText("You undid a change")).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("link", { name: "Back to plan" }).click();
  await expect(minutesOf(page, "Workout 1")).toHaveText(before!);

  // A phone: the editor, and rest changed in the item editor.
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(planUrl);
  await expect(page.getByRole("tab", { name: "Workout 1" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/^About \d+ min$/)).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: /Bench Press/ }).click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByRole("heading", { name: /Bench Press/ })).toBeVisible();
  await expect(editor.locator(".adjuster").filter({ hasText: "Rest" })).toContainText("1:30");
  await editor.getByRole("button", { name: "More rest" }).first().click();
  await expect(editor.locator(".adjuster").filter({ hasText: "Rest" })).toContainText("1:45");
  await expectNoAxeViolations(page);
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// Arrow keys move the selection, Alt+↑ moves an item, Delete removes it with an Undo note.
test("the week by keyboard: move, remove and undo", async ({ page }) => {
  await signUp(page, "e2e-keys");
  await page.getByRole("button", { name: "Try the reference plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.goto("/plan");
  await page.locator(".plan-list__link").first().click();
  const first = page.locator(".day").first().locator(".it");
  await expect(first.first()).toContainText("Cat-Cow");
  await first.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".it:focus")).toContainText("Bird Dog");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(first.first()).toContainText("Bird Dog");
  await expect(page.locator(".it:focus")).toContainText("Bird Dog");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".it:focus")).toContainText("Cat-Cow");
  await page.keyboard.press("Delete");
  await expect(page.getByRole("status").filter({ hasText: "Removed Cat-Cow" })).toBeVisible();
  await expect(page.locator(".day").nth(1).locator(".it").first()).toContainText("Bird Dog");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Put back.")).toBeVisible();
  await expect(page.locator(".day").nth(1).locator(".it").first()).toContainText("Cat-Cow");
});

// Copying an exercise with everything on it: "Copy to…" on a computer and on a phone, Option
// held while dragging, and Undo. A plain drag still moves.
test("copy an exercise to another workout, by menu and by Option-drag", async ({ page }) => {
  await signUp(page, "e2e-copy");
  await page.getByRole("button", { name: "Try the reference plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.goto("/plan");
  await page.locator(".plan-list__link").first().click();
  const planUrl = new URL(page.url()).pathname;

  const days = page.locator(".day");
  const firstDay = days.first();
  const secondDay = days.nth(1);
  const secondName = (await secondDay.getAttribute("aria-label"))!;
  const source = firstDay.locator(".it").first();
  // The reference plan starts with Cat-Cow (waiting for it waits for the library's names).
  const name = "Cat-Cow";
  await expect(source.locator("b")).toHaveText(name);
  const secondCount = await secondDay.locator(".it").count();

  // The menu in the details panel: the copy lands at the end of the other workout.
  await source.click();
  const details = page.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: "Copy to…" }).click();
  await page.getByRole("menuitem", { name: secondName }).click();
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expect(secondDay.locator(".it")).toHaveCount(secondCount + 1);
  await expect(secondDay.locator(".it b").last()).toHaveText(name);
  // The original stays.
  await expect(firstDay.locator(".it b").first()).toHaveText(name);
  await expectNoAxeViolations(page);

  // Undo takes the copy away again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Put back.")).toBeVisible();
  await expect(secondDay.locator(".it")).toHaveCount(secondCount);

  // Option-drag copies to where it is dropped; the original stays.
  const target = secondDay.locator(".day__items li").first();
  const option = async (alt: boolean) => {
    const data = await page.evaluateHandle(() => new DataTransfer());
    await source.locator("xpath=ancestor::li[1]").dispatchEvent("dragstart", { dataTransfer: data });
    await target.dispatchEvent("dragover", { dataTransfer: data, altKey: alt });
    await target.dispatchEvent("drop", { dataTransfer: data, altKey: alt });
  };
  const firstCount = await firstDay.locator(".it").count();
  await option(true);
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expect(secondDay.locator(".it")).toHaveCount(secondCount + 1);
  await expect(secondDay.locator(".it b").first()).toHaveText(name);
  await expect(firstDay.locator(".it")).toHaveCount(firstCount);

  // A plain drag still moves: the first workout loses it.
  await option(false);
  await expect(firstDay.locator(".it")).toHaveCount(firstCount - 1);
  await expect(secondDay.locator(".it")).toHaveCount(secondCount + 2);

  // A phone: "Copy to…" in the item editor.
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(planUrl);
  await page.locator(".plan-editor__items button.ex").first().click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("button", { name: "Copy to…" }).click();
  await editor.getByRole("menuitem", { name: secondName }).click();
  await expect(page.getByRole("status").filter({ hasText: `Copied to ${secondName}` })).toBeVisible();
  await expectNoAxeViolations(page);
});
