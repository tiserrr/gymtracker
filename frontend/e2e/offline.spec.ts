// Logging without signal (spec §9.3), against the built app so the service worker is real:
// Today prepares the workouts, the network goes away, a workout starts and two sets are logged,
// the badge says they are on the phone, a reload still opens the app and the workout, and when
// the network is back the sets reach the server and the badge clears.
import { devices, expect, type Page, test } from "@playwright/test";

import { signUp } from "./helpers";

test.use({ ...devices["Pixel 7"] });

const DAY_A = "Day A: squat and push";
const WAITING = /Saved on this phone, will sync/;

/** How many prepared workouts the app keeps in IndexedDB. */
function preparedCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("gymtracker");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result.transaction("prepared").objectStore("prepared").count();
          count.onsuccess = () => resolve(count.result);
        };
      }),
  );
}

/** How many logged sets of a session the app keeps in IndexedDB. */
function storedSetCount(page: Page, sessionId: string): Promise<number> {
  return page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("gymtracker");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const sets = open.result.transaction("sets").objectStore("sets");
          const count = sets.index("sessionId").count(id);
          count.onsuccess = () => resolve(count.result);
        };
      }),
    sessionId,
  );
}

async function setDone(page: Page) {
  await page.getByRole("button", { name: "Set done" }).click();
  const skip = page.getByRole("button", { name: "Skip rest" });
  if (await skip.isVisible()) await skip.click();
}

test("sets logged offline survive a reload and sync when back online", async ({
  page,
  context,
}) => {
  await signUp(page, "e2e-offline");
  await page.getByRole("button", { name: "Try the reference plan" }).click();
  await expect(page.getByRole("button", { name: "Start another workout" })).toBeVisible();

  // The service worker controls the page (the app shell is cached), and Today has prepared
  // the plan's three workouts.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => preparedCount(page)).toBe(3);

  await context.setOffline(true);
  const title = await page.getByRole("heading", { level: 1 }).textContent();
  if (title === DAY_A) {
    await page.getByRole("button", { name: "Start workout" }).click();
  } else {
    await page.getByRole("button", { name: "Start another workout" }).click();
    await page.getByRole("button", { name: `Start ${DAY_A}` }).click();
  }
  await expect(page).toHaveURL(/\/workout\/[0-9a-f-]{36}$/);
  const sessionId = page.url().split("/").pop()!;

  // Two sets: cat-cow, then bird-dog on the right side.
  await expect(page.getByRole("heading", { name: "Lift" })).toBeVisible();
  await setDone(page);
  await setDone(page);
  const badge = page.locator(".sync-badge");
  await expect(badge).toHaveText(WAITING);
  await expect(badge).toContainText("Offline");
  const where = await page.locator(".workout__sub").textContent();
  const logged = page.getByText("done", { exact: true });
  const loggedBefore = await logged.count();
  expect(loggedBefore).toBeGreaterThan(0);
  // The badge shows after the first set is saved; wait for the second to be on the device too.
  await expect.poll(() => storedSetCount(page, sessionId)).toBe(2);

  // Reload without network: the service worker serves the app, IndexedDB the workout.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Lift" })).toBeVisible();
  await expect(page.locator(".workout__sub")).toHaveText(where!);
  await expect(logged).toHaveCount(loggedBefore);
  await expect(badge).toHaveText(WAITING);
  await page.screenshot({ path: "test-results/offline-badge.png" });

  // Back online: everything is sent and the badge says nothing.
  await context.setOffline(false);
  await expect(badge).toHaveText("");
  const response = await page.request.get(`/api/v1/sessions/${sessionId}`);
  expect(response.ok()).toBe(true);
  const session = (await response.json()) as { sets: { exercise_slug: string }[] };
  expect(session.sets).toHaveLength(2);
});
