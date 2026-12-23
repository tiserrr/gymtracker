// One person on two browsers with one workout, and a phone whose storage fails for a while.
import { devices, expect, test } from "@playwright/test";

import {
  breakStorage,
  expectLift,
  followPlan,
  planOf,
  readSession,
  repairStorage,
  serverSession,
  sessionIdOf,
  signUp,
} from "./helpers";

const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices["Pixel 7"];
test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

const DAY = "Invented squat day";
const plan = () =>
  planOf(DAY, [{ exercise: "barbell_squat", sets: 3, reps: [5, 5], kg: "60", rest: 60 }]);

test("finished on one, a set added on the other that has not heard: it stays finished", async ({
  browser,
  context,
  page,
}) => {
  await signUp(page, "e2e-two-browsers");
  await followPlan(page, plan());
  await page.getByRole("button", { name: "Start workout" }).click();
  const sessionId = await sessionIdOf(page);
  await page.getByRole("button", { name: "Set done" }).click();
  await serverSession(page, sessionId, 1);

  // The same sign-in in a browser of its own, with its own storage.
  const second = await browser.newContext({
    storageState: await context.storageState(),
    viewport,
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
  });
  const other = await second.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Resume" }).click();
  // The rest of the first set may still be running.
  const skip = other.getByRole("button", { name: "Skip rest" });
  await expect(skip.or(other.getByRole("button", { name: "Set done" }))).toBeVisible();
  if (await skip.isVisible()) await skip.click();
  await expectLift(other);
  await second.setOffline(true);

  // Finished on the first.
  await page.getByRole("button", { name: "Skip rest" }).click();
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Finish workout now" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  await expect.poll(async () => (await readSession(page, sessionId))?.status).toBe("finished");

  // A set on the second, then the signal is back.
  await other.getByRole("button", { name: "Set done" }).click();
  await expect(other.getByRole("heading", { name: "Rest" })).toBeVisible();
  await second.setOffline(false);
  await expect(other.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  const session = await serverSession(page, sessionId, 2);
  expect(session.status).toBe("finished");
  await second.close();
});

test("a set that could not be saved is there after Back and Forward, then sent", async ({
  page,
}) => {
  test.slow(); // waits for the app's own timers
  await signUp(page, "e2e-failed-save");
  await followPlan(page, plan());
  await page.getByRole("button", { name: "Start workout" }).click();
  const sessionId = await sessionIdOf(page);
  await expectLift(page);
  // The started workout is on the server, without sets, before the storage fills up.
  await serverSession(page, sessionId, 0);
  await breakStorage(page);
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByText("Could not save on this phone")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/workout/${sessionId}$`));
  // Still resting after that set.
  await page.getByRole("button", { name: "Skip rest" }).click();
  await page.getByRole("button", { name: "All sets" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await expect(sheet.getByRole("button", { name: /^1\s*60 × 5/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  expect((await readSession(page, sessionId))?.sets).toEqual([]);

  await repairStorage(page);
  // Stored at the next try, within 5 s; sent at the latest by the 30 s timer.
  await expect
    .poll(async () => (await readSession(page, sessionId))?.sets.length, { timeout: 45_000 })
    .toBe(1);
  const session = (await readSession(page, sessionId))!;
  expect(Number(session.sets[0]!.weight_kg)).toBe(60);
  await expect(page.getByText("Could not save on this phone")).toHaveCount(0);
});
