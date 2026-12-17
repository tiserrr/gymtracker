// Logging without signal (spec §9.3), against the built app so the service worker is real:
// Today prepares the workouts, the network goes away, a workout starts and two sets are logged,
// the badge says they are on the phone, a reload still opens the app and the workout, and when
// the network is back the sets reach the server and the badge clears.
import { devices, expect, type Page, test } from "@playwright/test";

import { signUp, startFromOtherDay } from "./helpers";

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
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();

  // The service worker controls the page (the app shell is cached), and Today has prepared
  // the plan's three workouts.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => preparedCount(page)).toBe(3);

  await context.setOffline(true);
  await startFromOtherDay(page, DAY_A);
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

// An installed app from before the redesign (Review Focus 5): its service worker and its cache
// are the old ones, and it still holds sets that never reached the server. Loading the new
// build replaces the old cache and sends the sets.
test("an old install gets the new build and keeps its unsent sets", async ({ page, context }) => {
  await signUp(page, "e2e-upgrade");
  await page.getByRole("button", { name: "Try the reference plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => preparedCount(page)).toBe(3);

  // Two sets logged without signal: they are on the phone only.
  await context.setOffline(true);
  await startFromOtherDay(page, DAY_A);
  const sessionId = page.url().split("/").pop()!;
  await setDone(page);
  await setDone(page);
  await expect.poll(() => storedSetCount(page, sessionId)).toBe(2);

  // Make it the previous version's install: no current service worker, and the files of an
  // older precache under a name the new build does not use.
  const OLD_CACHE = "workbox-precache-http://localhost:5181/";
  await page.evaluate(async (old) => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) {
      await registration.unregister();
    }
    for (const name of await caches.keys()) await caches.delete(name);
    const cache = await caches.open(old);
    await cache.put("/index.html", new Response("<!doctype html><title>old</title>"));
  }, OLD_CACHE);

  // The signal comes back and the app is opened again: the new build is what runs.
  await context.setOffline(false);
  await page.goto("/");
  // The new service worker installs on this load and controls the next one.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain(OLD_CACHE);
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();

  // The sets went to the server.
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/sessions/${sessionId}`);
      if (!response.ok()) return -1;
      return ((await response.json()) as { sets: unknown[] }).sets.length;
    })
    .toBe(2);
});

// A Today answer kept by the previous version has no `week`, `next` or `done_this_week`. Read
// without signal by the new build, Today still opens.
test("today kept by the previous version opens offline", async ({ page, context }) => {
  await signUp(page, "e2e-kept-today");
  await page.getByRole("button", { name: "Try the reference plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => preparedCount(page)).toBe(3);
  // Today is kept on the phone a moment after it is shown: wait for it rather than race it.
  await expect.poll(() => keptTodayExists(page)).toBe(true);

  // Take the new fields out of the kept answer, as the previous version stored it.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("gymtracker");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const meta = open.result.transaction("meta", "readwrite").objectStore("meta");
          const read = meta.get("today");
          read.onsuccess = () => {
            const kept = read.result as
              | { date: string; today: Record<string, unknown> }
              | undefined;
            if (!kept) return reject(new Error("no kept Today"));
            delete kept.today.week;
            delete kept.today.next;
            delete kept.today.done_this_week;
            const write = meta.put(kept, "today");
            write.onsuccess = () => resolve();
            write.onerror = () => reject(write.error);
          };
        };
      }),
  );

  await context.setOffline(true);
  await page.reload();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toBeVisible();
  await expect(title).toHaveText(/^(Today|Day [ABC]: .+)$/);
  await expect(page.getByText(/could not|went wrong|no connection/i)).toHaveCount(0);
});

/** Whether the phone holds a kept Today answer yet. */
function keptTodayExists(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      new Promise<boolean>((resolve, reject) => {
        const open = indexedDB.open("gymtracker");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction("meta").objectStore("meta").get("today");
          read.onsuccess = () => resolve(read.result !== undefined);
          read.onerror = () => reject(read.error);
        };
      }),
  );
}
