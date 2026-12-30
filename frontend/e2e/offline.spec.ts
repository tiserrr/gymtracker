// Logging without signal (spec §9.3), against the built app so the service worker is real:
// Today prepares the workouts, the network goes away, a workout starts and two sets are logged,
// Lift says they are not synced yet, a reload still opens the app and the workout, and when
// the network is back the sets reach the server and the line clears.
//
// Two workouts without signal (Review Focus 1): the second knows what the first won, a plate is
// won and a set fixed offline, and once online the server's summary names the same plate.
import { devices, expect, type Page, test } from "@playwright/test";

import {
  expectLift,
  followPlan,
  planOf,
  readSession,
  sessionIdOf,
  signUp,
  startFromOtherDay,
  typeWeight,
} from "./helpers";

test.use({ ...devices["Pixel 7"] });

const DAY_A = "Day A: squat and push";
const NOT_SYNCED = "Not synced yet";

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

/**
 * Wait until the service worker is installed and active: from then on every page load is served
 * by it, with or without signal. (The page it was installed from comes under it too, unless that
 * page was still loading at the moment it became active, so `controller` is not the thing to wait
 * for here.)
 */
async function serviceWorkerActive(page: Page) {
  // Polled from the test: waitForFunction does not wait for a promise, so it cannot ask
  // getRegistration().
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
    )
    .toBe("activated");
}

async function setDone(page: Page) {
  await page.getByRole("button", { name: "Set done" }).click();
  const skip = page.getByRole("button", { name: "Skip rest" });
  if (await skip.isVisible()) await skip.click();
}

// The first visit: once the service worker is installed it also takes the page it was installed
// from, so even a first session that loses signal is served by it (clientsClaim in
// vite.config.ts). No navigation happens here, so nothing else can bring the page under it.
test("the page of a first visit comes under the service worker once it is active", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await serviceWorkerActive(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
});

test("sets logged offline survive a reload and sync when back online", async ({
  page,
  context,
}) => {
  await signUp(page, "e2e-offline");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();

  // The service worker is active (the app shell is cached), and Today has prepared the plan's
  // three workouts.
  await serviceWorkerActive(page);
  await expect.poll(() => preparedCount(page)).toBe(3);

  await context.setOffline(true);
  await startFromOtherDay(page, DAY_A);
  const sessionId = page.url().split("/").pop()!;

  // Two sets: cat-cow, then bird-dog on the right side.
  await expectLift(page);
  await setDone(page);
  await setDone(page);
  // The line beside the leave button says the sets wait for a signal.
  const syncLine = page.locator(".lift__sync");
  await expect(syncLine).toHaveText(NOT_SYNCED);
  const name = await page.getByRole("heading", { level: 1 }).textContent();
  const where = await page.locator(".lift__set").textContent();
  await expect(page.locator(".lift__side")).toHaveText("Left side");
  // The line shows after the first set is saved; wait for the second to be on the device too.
  await expect.poll(() => storedSetCount(page, sessionId)).toBe(2);

  // Reload without network: the service worker serves the app, IndexedDB the workout.
  await page.reload();
  await expectLift(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name!);
  await expect(page.locator(".lift__set")).toHaveText(where!);
  await expect(page.locator(".lift__side")).toHaveText("Left side");
  await expect(syncLine).toHaveText(NOT_SYNCED);
  await page.screenshot({ path: "test-results/offline-not-synced.png" });

  // Back online: everything is sent and the line says nothing.
  await context.setOffline(false);
  await expect(syncLine).toHaveText("");
  const response = await page.request.get(`/api/v1/sessions/${sessionId}`);
  expect(response.ok()).toBe(true);
  const session = (await response.json()) as { sets: { exercise_slug: string }[] };
  expect(session.sets).toHaveLength(2);
});

test("two workouts without signal: the second knows what the first won", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const DAY = "Invented squat day";
  await signUp(page, "e2e-offline-plates");
  await followPlan(
    page,
    planOf(DAY, [{ exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "60", rest: 60 }]),
  );
  await serviceWorkerActive(page);
  await expect.poll(() => preparedCount(page)).toBe(1);
  await context.setOffline(true);

  // The first workout: the first workout's plate, and the squat's start at 60.
  await page.getByRole("button", { name: "Start workout" }).click();
  const first = await sessionIdOf(page);
  await setDone(page);
  await setDone(page);
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  await expect(page.getByRole("img", { name: "1 workout plate, won" })).toBeVisible();
  // Done goes to Today without signal; the workout stays on this phone.
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/$/);

  // The second: the next plate is 70, so it knows the start the first set.
  await page.getByRole("button", { name: "Start workout" }).click();
  const second = await sessionIdOf(page);
  expect(second).not.toBe(first);
  await expect(
    page.getByRole("img", { name: "Barbell Squat, 70 kg plate, 10 kg to go" }),
  ).toBeVisible();
  await typeWeight(page, "70");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("img", { name: "Barbell Squat, 70 kg plate, won" })).toBeVisible();
  await page.getByRole("button", { name: "Skip rest" }).click();

  // 800 by mistake in the last set, fixed on Finish: the 70 is the plate won, and the first
  // workout's plate is not won twice.
  await typeWeight(page, "800");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();
  await expect(page.getByRole("img", { name: "Barbell Squat, 800 kg plate, won" })).toBeVisible();
  await page.getByRole("button", { name: "Fix a set" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: /^2\s*800 × 5/ }).click();
  await typeWeight(sheet, "70");
  await sheet.getByRole("button", { name: "Save" }).click();
  await sheet.getByRole("button", { name: "Close" }).click();
  const won = page.getByRole("img", { name: /plate, won$/ });
  await expect(won).toHaveCount(1);
  await expect(won).toHaveAccessibleName("Barbell Squat, 70 kg plate, won");

  // Online: both workouts reach the server, whose summary names the same plates.
  await context.setOffline(false);
  const summary = async (id: string) => {
    if ((await readSession(page, id))?.status !== "finished") return null;
    const response = await page.request.get(`/api/v1/sessions/${id}/summary`);
    const { plates } = (await response.json()) as {
      plates: { family: string; value: string; slug: string | null }[];
    };
    return plates.map((p) => ({ family: p.family, value: Number(p.value), slug: p.slug }));
  };
  await expect
    .poll(() => summary(second), { timeout: 15_000 })
    .toEqual([{ family: "weight", value: 70, slug: "barbell_squat" }]);
  await expect
    .poll(() => summary(first))
    .toEqual([{ family: "workouts", value: 1, slug: null }]);
  await expect(won).toHaveAccessibleName("Barbell Squat, 70 kg plate, won");
});

test("on a later day without signal: choose a workout and start it", async ({ page, context }) => {
  await signUp(page, "e2e-next-day");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await serviceWorkerActive(page);
  await expect.poll(() => preparedCount(page)).toBe(3);
  await expect.poll(() => keptTodayExists(page)).toBe(true);

  await context.setOffline(true);
  await page.clock.setFixedTime(Date.now() + 24 * 60 * 60 * 1000);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Choose a workout" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${DAY_A}`) }).click();
  await sessionIdOf(page);
  await expectLift(page);
});

test("without signal: swap for a one-arm exercise found by search, log both sides, finish", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const DAY = "Invented row day";
  await signUp(page, "e2e-offline-swap");
  await followPlan(
    page,
    planOf(DAY, [{ exercise: "barbell_squat", sets: 1, reps: [8, 8], kg: "60", rest: 60 }]),
  );
  await serviceWorkerActive(page);
  await expect.poll(() => preparedCount(page)).toBe(1);
  await expect.poll(() => keptExercisesExist(page)).toBe(true);
  await context.setOffline(true);

  await page.getByRole("button", { name: "Start workout" }).click();
  const id = await sessionIdOf(page);
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Swap exercise" }).click();
  const swap = page.getByRole("dialog", { name: "Swap" });
  await swap.getByRole("searchbox").fill("one arm row");
  await swap.getByRole("button", { name: /^One-Arm Dumbbell Row/ }).click();
  await expect(swap.getByRole("switch", { name: "Each side" })).toBeChecked();
  await swap.getByRole("textbox", { name: "Weight" }).fill("20");
  await swap.getByRole("button", { name: "Swap", exact: true }).click();

  // The first side, then the app opened again: the other side is what is left.
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("One-Arm Dumbbell Row");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect.poll(() => storedSetCount(page, id)).toBe(1);
  await page.reload();
  await expectLift(page);
  await expect(heading).toHaveText("One-Arm Dumbbell Row");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY} done` })).toBeVisible();

  await context.setOffline(false);
  await expect
    .poll(async () => (await readSession(page, id))?.status, { timeout: 15_000 })
    .toBe("finished");
  const { sets } = (await (await page.request.get(`/api/v1/sessions/${id}`)).json()) as {
    sets: { exercise_slug: string; side: string | null }[];
  };
  expect(sets.map((set) => set.exercise_slug)).toEqual(Array(2).fill("one-arm_dumbbell_row"));
  expect(sets.map((set) => set.side).sort()).toEqual(["left", "right"]);
});

// An installed app from before the redesign (Review Focus 5): its service worker and its cache
// are the old ones, and it still holds sets that never reached the server. Loading the new
// build replaces the old cache and sends the sets.
test("an old install gets the new build and keeps its unsent sets", async ({ page, context }) => {
  await signUp(page, "e2e-upgrade");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await serviceWorkerActive(page);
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
  const OLD_CACHE = `workbox-precache-http://localhost:${process.env.GT_E2E_PREVIEW_PORT ?? 5181}/`;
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
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await serviceWorkerActive(page);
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

const keptTodayExists = (page: Page) => isKept(page, "today");
/** The list of exercises, which Swap searches without signal. */
const keptExercisesExist = (page: Page) => isKept(page, "exercises");

/** Whether the phone keeps this record of `meta`. */
function isKept(page: Page, key: string): Promise<boolean> {
  return page.evaluate(
    (record) =>
      new Promise<boolean>((resolve, reject) => {
        const open = indexedDB.open("gymtracker");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction("meta").objectStore("meta").get(record);
          read.onsuccess = () => resolve(read.result !== undefined);
          read.onerror = () => reject(read.error);
        };
      }),
    key,
  );
}
