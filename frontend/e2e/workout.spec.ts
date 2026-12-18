// Logging a workout on a phone: import the reference plan, start Day A (the Monday workout), log
// three sets with one weight change, use "+30 sec" and "Skip rest", finish and see the summary.
// The Lift and Rest screens must pass an axe scan with zero violations.
import { devices, expect, test } from "@playwright/test";

import {
  expectLift,
  expectNoAxeViolations,
  signUp,
  skipExercises,
  startFromOtherDay,
} from "./helpers";

test.use({ ...devices["Pixel 7"] });

const DAY_A = "Day A: squat and push";

test("log a workout from the reference plan and see the summary", async ({ page }) => {
  await signUp(page, "e2e-workout");

  await page.getByRole("button", { name: "Try the reference plan" }).click();
  // Whatever weekday the test runs on, start Day A from Other day.
  await startFromOtherDay(page, DAY_A);
  const sessionId = page.url().split("/").pop()!;

  // Day A opens with six mobility exercises; skip them to reach the squat and its warm-ups.
  await expectLift(page);
  await skipExercises(page, 6);
  await expect(page.getByText("Warm-up 1 of 2")).toBeVisible();

  // Set 1: a warm-up, one step (the user's increment for the equipment) heavier than suggested.
  const weight = page.getByLabel("weight", { exact: true });
  const suggested = await weight.inputValue();
  await page.getByRole("button", { name: "More weight" }).click();
  await expect(weight).not.toHaveValue(suggested);
  const heavier = Number(await weight.inputValue());
  expect(heavier).toBeGreaterThan(Number(suggested));
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Set done" }).click();

  // Rest: +30 sec, then skip.
  await expect(page.getByRole("heading", { name: "Rest" })).toBeVisible();
  await expect(page.getByText(/^Then .+ × \d+$/)).toBeVisible();
  await page.getByRole("button", { name: "+30 sec" }).click();
  await expect(page.locator(".rest__clock")).toHaveText(/^1:[23]\d$/);
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Skip rest" }).click();

  // Set 2: the heavier warm-up. Set 3: the first working set.
  await expect(page.getByText("Warm-up 2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Set done" }).click();
  await page.getByRole("button", { name: "Skip rest" }).click();
  await expect(page.getByText(/^Set 1 of \d$/)).toBeVisible(); // 2 in a deload week
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { name: "Rest" })).toBeVisible();

  // Finish early from All sets.
  await page.getByRole("button", { name: "Skip rest" }).click();
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Finish workout now" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY_A} done` })).toBeVisible();
  await expect(page.getByText(/^\d+ minutes?, 1 set\b/)).toBeVisible(); // warm-ups do not count
  await expect(page.getByRole("button", { name: "Fix a set" })).toBeVisible();

  // The skipped exercises can go into the plan.
  await expect(
    page.getByRole("heading", { name: "Save these changes to your plan?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save to plan" }).click();
  await expect(page.getByText("Saved to your plan.")).toBeVisible();

  // The server has the finished session with the three sets, the weight change included.
  const session = (await (await page.request.get(`/api/v1/sessions/${sessionId}`)).json()) as {
    status: string;
    sets: { kind: string; weight_kg: string; rest_taken_s: number | null }[];
  };
  expect(session.status).toBe("finished");
  expect(session.sets.map((s) => s.kind)).toEqual(["warmup", "warmup", "working"]);
  expect(Number(session.sets[0]!.weight_kg)).toBe(heavier);
  expect(session.sets[0]!.rest_taken_s).not.toBeNull();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/$/);
});
