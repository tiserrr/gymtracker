// A new account, from the first day to the first plate, and what one person leaves on a shared
// browser for the next: nothing.
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import {
  comeBack,
  expectLift,
  expectStillAndAccessible,
  followPlan,
  planOf,
  serverSession,
  sessionIdOf,
  signUp,
  skipExercises,
  startFromOtherDay,
} from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("a new account takes the sample plan, finishes one set, and Today shows the first plate", async ({
  page,
}) => {
  await signUp(page, "e2e-new");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await startFromOtherDay(page, "Day A: squat and push");
  const sessionId = await sessionIdOf(page);
  await expectLift(page);
  await skipExercises(page, 6); // the mobility moves
  // Two warm-up sets, which do not count, then the one working set.
  for (let set = 0; set < 3; set++) {
    await page.getByRole("button", { name: "Set done" }).click();
    await page.getByRole("button", { name: "Skip rest" }).click();
  }
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Finish workout now" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("img", { name: "1 workout plate, won" })).toBeVisible();
  await serverSession(page, sessionId, 3);

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/$/);
  const won = page.locator(".today__won");
  await expect(won).toBeVisible();
  await expect(won.getByRole("img", { name: "First workout plate, won" })).toBeVisible();
  await expectStillAndAccessible(page);
});

const HIS_DAY = "Invented day of the first person";

/** What can tell A apart in what the browser keeps. */
interface Traces {
  sessionId: string;
  email: string;
}

/** Everything the browser keeps for the app, by where: what the next person could read. */
const keptIn = (page: Page) =>
  page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const kept: Record<string, string> = {
      localStorage: JSON.stringify({ ...localStorage }),
      sessionStorage: JSON.stringify({ ...sessionStorage }),
    };
    for (const { name } of await indexedDB.databases()) {
      const database = await done(indexedDB.open(name!));
      for (const store of database.objectStoreNames) {
        const records = database.transaction(store).objectStore(store);
        const [keys, values] = await Promise.all([done(records.getAllKeys()), done(records.getAll())]);
        kept[`${name}/${store}`] = JSON.stringify([keys, values]);
      }
      database.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        kept[`cache ${name} ${request.url}`] = await (await cache.match(request))!.text();
      }
    }
    return kept;
  });

/** Nothing of A's is kept in the browser that the next person uses. */
async function nothingKept(page: Page, { sessionId, email }: Traces) {
  const kept = await keptIn(page);
  expect(Object.keys(kept)).toContain("gymtracker/sessions"); // it did look at the app's own
  const found = Object.entries(kept).flatMap(([where, text]) =>
    [sessionId, HIS_DAY, email].filter((his) => text.includes(his)).map((his) => `${where}: ${his}`),
  );
  expect(found).toEqual([]);
}

/**
 * A's workout is open in one tab; A signs out in a second one and then logs a set in the first.
 * Returns the second tab, signed out, and what is A's.
 */
async function leftOpen(context: BrowserContext, page: Page) {
  await page.clock.install(); // so that the first tab's retries can be brought on later
  const email = await signUp(page, "e2e-leaves");
  await followPlan(
    page,
    planOf(HIS_DAY, [{ exercise: "barbell_squat", sets: 3, reps: [5, 5], kg: "60", rest: 60 }]),
  );
  await page.getByRole("button", { name: "Start workout" }).click();
  const sessionId = await sessionIdOf(page);
  await expectLift(page);

  const other = await context.newPage();
  await other.goto("/settings");
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(other).toHaveURL(/\/sign-in$/);

  await page.getByRole("button", { name: "Set done" }).click();
  // Refused by the phone, which nobody is signed in on: the screen says so, or has left.
  await expect(
    page.getByText("Could not save on this phone").or(page.getByLabel("Email")),
  ).toBeVisible();
  const his = { sessionId, email };
  await nothingKept(other, his);
  return { other, his };
}

/**
 * Nothing of A's is in the account `next` is signed in to, on the server or on Today, nor in what
 * the browser keeps.
 */
async function nothingArrived(page: Page, next: Page, his: Traces, workoutsBefore: number) {
  const { sessionId } = his;
  // Whatever the first tab still holds, it has every chance to save and send it: the app comes
  // back to it, its retries (5 s) and its timer (30 s) come round, and it is opened again.
  await comeBack(page);
  await page.clock.fastForward("00:35");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");

  expect((await next.request.get(`/api/v1/sessions/${sessionId}`)).status()).toBe(404);
  const wall = await next.request.get("/api/v1/progress/wall?period=all");
  expect(wall.status()).toBe(200);
  const { stacks } = (await wall.json()) as {
    stacks: { session_id: string; workout_name: string }[];
  };
  expect(stacks.filter((s) => s.session_id === sessionId || s.workout_name === HIS_DAY)).toEqual([]);
  const today = (await (await next.request.get("/api/v1/today")).json()) as {
    active_session_id: string | null;
    done_this_week: number;
  };
  expect(today.active_session_id).toBeNull();
  expect(today.done_this_week).toBe(workoutsBefore);
  await next.goto("/");
  await expect(next.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(next.getByText(HIS_DAY)).toHaveCount(0);
  await expect(next.getByRole("button", { name: "Resume" })).toHaveCount(0);
  await nothingKept(next, his);
}

test("a set logged after signing out in another tab never reaches the next person", async ({
  context,
  page,
}) => {
  const { other, his } = await leftOpen(context, page);
  await signUp(other, "e2e-comes");
  await expect(
    other.getByRole("heading", { level: 1, name: "Your first plate is waiting" }),
  ).toBeVisible();
  await nothingArrived(page, other, his, 0);
});

test("nor the demo, started in the next person's place", async ({ context, page }) => {
  test.slow(); // seeding a demo takes a while when the tests run side by side
  const { other, his } = await leftOpen(context, page);
  await other.getByRole("button", { name: "Try the demo" }).click();
  await expect(other).toHaveURL(/\/$/, { timeout: 20_000 });
  const today = (await (await other.request.get("/api/v1/today")).json()) as {
    done_this_week: number;
  };
  await nothingArrived(page, other, his, today.done_this_week);
});
