// Fixing a logged set (spec redesign §4.3, §4.6, ADR 0005 row 17), on a phone.
//
// - 800 typed instead of 80 (Review Focus 4): the plates appear, then disappear when the set is
//   corrected, on Rest during the workout and with Fix a set on Finish; the server has the
//   corrected figures and its summary names no plate.
// - Remove a set in All sets, Undo puts it back; a set removed for good is the next to do again
//   and never reaches the server.
import { expect, type Locator, type Page, test } from "@playwright/test";

import { followPlan, planOf, readSession, serverSession, sessionIdOf, signUp } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const DAY = "Invented squat day";
const WON = /plate, won$/;

async function skipRest(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  await page.getByRole("button", { name: "Skip rest" }).click();
}

/** The weights of the workout's sets on the server, in the order done. */
async function weights(page: Page, sessionId: string): Promise<number[] | null> {
  return (await readSession(page, sessionId))?.sets.map((s) => Number(s.weight_kg)) ?? null;
}

/** Types a weight into a figure, as a person does: the field, then away from it. */
async function typeWeight(scope: Page | Locator, kg: string) {
  const field = scope.getByLabel("weight", { exact: true });
  await field.fill(kg);
  await field.blur();
  await expect(field).toHaveValue(kg);
}

test("800 instead of 80: the plates come, and go when the set is fixed", async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page, "e2e-fix-800");
  await followPlan(
    page,
    planOf(DAY, [{ exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "80", rest: 60 }]),
  );

  // The first workout sets the squat's start at 80.
  await page.getByRole("button", { name: "Start workout" }).click();
  const first = await sessionIdOf(page);
  await page.getByRole("button", { name: "Set done" }).click();
  await skipRest(page);
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  await serverSession(page, first, 2);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/$/);

  // The second: 800 by mistake. Every plate from 90 to 800 is won at once.
  await page.getByRole("button", { name: "Start workout" }).click();
  const second = await sessionIdOf(page);
  await expect(page.getByRole("img", { name: /^Barbell Squat, 90 kg plate, 10 kg to go$/ })).toBeVisible();
  await typeWeight(page, "800");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Barbell Squat, 800 kg plate, won" })).toBeVisible();

  // Fixed during the rest: no plate is left (the server hears of it with the next set).
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit set" });
  await typeWeight(edit, "80");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toHaveCount(0);
  await expect(page.getByRole("img", { name: WON })).toHaveCount(0);

  // 800 again in the last set, which finishes the workout with the plate.
  await page.getByRole("button", { name: "Skip rest" }).click();
  await typeWeight(page, "800");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  await expect(page.getByRole("img", { name: "Barbell Squat, 800 kg plate, won" })).toBeVisible();

  // Fixed on Finish: the plate goes, and the server agrees.
  await page.getByRole("button", { name: "Fix a set" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: /^2\s*800 × 5/ }).click();
  await typeWeight(sheet, "80");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("button", { name: /^2\s*80 × 5/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("img", { name: WON })).toHaveCount(0);
  await expect(page.getByText("2 blocks added")).toBeVisible();

  await expect.poll(() => weights(page, second)).toEqual([80, 80]);
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/sessions/${second}/summary`);
      return ((await response.json()) as { plates: unknown[] }).plates.length;
    })
    .toBe(0);
});

test("remove a set, undo, then remove one for good and do it again", async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page, "e2e-fix-remove");
  await followPlan(
    page,
    planOf(DAY, [{ exercise: "barbell_squat", sets: 3, reps: [5, 5], kg: "80", rest: 60 }]),
  );
  await page.getByRole("button", { name: "Start workout" }).click();
  const sessionId = await sessionIdOf(page);

  // Set 1 at 80, set 2 one step heavier, so their rows read differently.
  await page.getByRole("button", { name: "Set done" }).click();
  await skipRest(page);
  await page.getByRole("button", { name: "More weight" }).click();
  await expect(page.getByLabel("weight", { exact: true })).toHaveValue("82.5");
  await page.getByRole("button", { name: "Set done" }).click();
  await skipRest(page);
  await expect(page.locator(".lift__set")).toHaveText("Set 3 of 3");

  // Remove set 2 in All sets, then Undo: it is logged again.
  await page.getByRole("button", { name: "All sets" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: /^2\s*82\.5 × 5/ }).click();
  await sheet.getByRole("button", { name: "Remove set" }).click();
  await expect(page.getByText("Set removed")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^2\s*82\.5 × 5/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Undo" }).click();
  await expect(sheet.getByRole("button", { name: /^2\s*82\.5 × 5.*done$/ })).toBeVisible();

  // Remove set 1 for good: it is the next set to do.
  await sheet.getByRole("button", { name: /^1\s*80 × 5/ }).click();
  await sheet.getByRole("button", { name: "Remove set" }).click();
  await expect(sheet.getByRole("button", { name: /^1\s*80 × 5/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".lift__set")).toHaveText("Set 1 of 3");

  // Done again, then set 3, which finishes the workout.
  await page.getByRole("button", { name: "Set done" }).click();
  await skipRest(page);
  await expect(page.locator(".lift__set")).toHaveText("Set 3 of 3");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();

  // The server has one set at each place, the one removed for good not among them.
  await expect
    .poll(async () => (await readSession(page, sessionId))?.sets.map((s) => s.set_index).sort())
    .toEqual([0, 1, 2]);
  const session = await serverSession(page, sessionId, 3);
  expect(session.status).toBe("finished");
  expect(session.sets.find((s) => s.set_index === 1)?.weight_kg).toMatch(/^82\.50*$/);
});
