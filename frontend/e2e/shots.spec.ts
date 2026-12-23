// Pictures of the built screens, to compare with the approved ones in
// `docs/design/redesign/screens/` (each redesign plan's last task). Not part of `make e2e`: it
// runs only when SHOTS_DIR names a folder for the pictures, e.g.
//
//   SHOTS_DIR=/some/folder pnpm exec playwright test shots --project chromium
//
// Each picture is taken at its own size: `-phone` 390 wide at 1.5× (as the pictures are drawn),
// `-desktop` 1440 wide, as tall as the approved picture (read from its JPEG header), so the
// floating tab bar and Start land where they do in the picture. With SHOTS_DIR set, `side-by-side/` gets the
// approved picture on the left and the built screen on the right at the same scale.
//
// Data is invented: a new account with the sample plan, and the demo for an exercise with
// history. Today's states that depend on the weekday (a waiting workout, nothing planned) are
// made by changing the server's Today answer in the browser only. The workout's pictures come
// from an invented plan done as a person does it; "Not synced yet" is made by turning the sync
// request down in the browser only.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";

import {
  followPlan,
  planOf,
  readSignInLink,
  signUp,
  typeWeight,
} from "./helpers";

const DIR = process.env.SHOTS_DIR;
// Playwright runs from frontend/.
const PICTURES = resolve("../docs/design/redesign/screens");
// The library photos the pictures were drawn with, named "<exercise>_<n>.jpg".
const PHOTOS = resolve("../docs/design/redesign/source/ph");

test.skip(!DIR, "Set SHOTS_DIR to take the pictures.");
test.describe.configure({ mode: "serial" });

/** A JPEG's size in pixels, from its start-of-frame marker. */
function jpegSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  let at = 2;
  while (at < bytes.length) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error(`no size in ${file}`);
}

/** The approved picture's size in CSS pixels (the small phone is 375 wide, the others 390). */
function pictureSize(name: string) {
  const scale = name.endsWith("-phone") ? 1.5 : 1;
  const { width, height } = jpegSize(join(PICTURES, `${name}.jpg`));
  return { width: Math.round(width / scale), height: Math.round(height / scale) };
}

/** The test server has no exercise photos: those the design has are served, the rest stay 404. */
async function servePhotos(context: BrowserContext) {
  await context.route("**/media/**", (route) => {
    const [exercise, photo] = new URL(route.request().url()).pathname.split("/").slice(-2);
    const file = join(PHOTOS, `${exercise}_${photo}`);
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
}

/** A page at the picture's size; with `from`, signed in as that page's account. */
async function open(browser: Browser, name: string, from?: BrowserContext) {
  const phone = name.endsWith("-phone");
  const context = await browser.newContext({
    viewport: pictureSize(name),
    deviceScaleFactor: phone ? 1.5 : 1,
    baseURL: test.info().project.use.baseURL,
    storageState: from ? await from.storageState() : undefined,
  });
  await servePhotos(context);
  return context.newPage();
}

/** Until a sheet has risen. */
async function settle(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
}

async function shot(page: Page, name: string) {
  // Let fonts, pictures and the 400 ms loading delay settle.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: join(DIR!, `${name}.png`) });
}

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
}

/** An account that went through setup and has no plan yet. */
async function setUp(page: Page) {
  await signIn(page, `shots-${Date.now()}-${Math.round(Math.random() * 1e6)}@example.test`);
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
}

/** An account that went through setup and follows the sample plan. */
async function newAccount(page: Page) {
  await setUp(page);
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
}

type WeekState = "today" | "waiting" | "upcoming" | "open" | "done";
interface WeekRow {
  workout_id: string;
  name: string;
  weekday: number | null;
  predicted_s: number;
  state: WeekState;
  done_on: string | null;
}

/** This week's date for a weekday (0 = Monday), as the server writes dates. */
function thisWeek(weekday: number): string {
  const day = new Date();
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7) + weekday);
  return day.toLocaleDateString("en-CA");
}

/**
 * Today as on a Wednesday or a Thursday of the sample plan (Day A Monday, Day B Wednesday,
 * Day C Friday): "today" offers Day B on its day, "waiting" offers it the day after, "nothing"
 * has Day A and Day B done and Day C next.
 */
async function todayAs(page: Page, kind: "today" | "waiting" | "nothing") {
  await page.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown> & { week: WeekRow[] };
    const [a, b, c] = body.week;
    a!.state = "done";
    a!.done_on = thisWeek(0);
    b!.state = kind === "nothing" ? "done" : kind;
    b!.done_on = kind === "nothing" ? thisWeek(2) : null;
    c!.state = "upcoming";
    c!.done_on = null;
    body.workouts =
      kind === "nothing"
        ? []
        : [
            {
              workout_id: b!.workout_id,
              name: b!.name,
              predicted_s: b!.predicted_s,
              reason: kind === "today" ? "weekday" : "waiting",
            },
          ];
    body.next = { workout_id: c!.workout_id, date: thisWeek(4) };
    body.done_this_week = kind === "nothing" ? 2 : 1;
    await route.fulfill({ response, json: body });
  });
}

test("signed out and setup", async ({ browser }) => {
  for (const name of ["sign-in-desktop", "sign-in-phone"]) {
    const page = await open(browser, name);
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
    await shot(page, name);
    await page.context().close();
  }

  let page = await open(browser, "link-expired-phone");
  await page.goto("/auth/verify#token=not-a-real-token");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await shot(page, "link-expired-phone");
  await page.context().close();

  page = await open(browser, "check-email-phone");
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(`shots-${Date.now()}@example.test`);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await shot(page, "check-email-phone");
  await page.context().close();

  for (const name of ["setup-desktop", "setup-phone"]) {
    page = await open(browser, name);
    await signIn(page, `shots-setup-${Date.now()}@example.test`);
    await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
    await shot(page, name);
    await page.context().close();
  }
});

// The first day, also on the small phone, which has no picture of its own.
test("today without a plan", async ({ browser }) => {
  for (const name of ["new-account-desktop", "new-account-phone"]) {
    const page = await open(browser, name);
    await setUp(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Your first plate is waiting" }),
    ).toBeVisible();
    await shot(page, name);
    if (name === "new-account-phone") {
      await page.setViewportSize({ width: 375, height: 667 });
      await shot(page, "new-account-small-phone");
    }
    await page.context().close();
  }
});

test("settings", async ({ browser }) => {
  for (const name of ["settings-desktop", "settings-phone"]) {
    const page = await open(browser, name);
    await newAccount(page);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await shot(page, name);
    if (name === "settings-phone") {
      // The sheet's picture is one screen tall: the same account, at that size.
      const sheet = await open(browser, "delete-account-phone", page.context());
      await sheet.goto("/settings");
      await sheet.getByRole("button", { name: "Delete my account" }).click();
      await expect(sheet.getByRole("dialog")).toBeVisible();
      await settle(sheet);
      await shot(sheet, "delete-account-phone");
      await sheet.context().close();
    }
    await page.context().close();
  }
});

test("exercises", async ({ browser }) => {
  for (const name of ["exercises-desktop", "exercises-phone"]) {
    const page = await open(browser, name);
    await newAccount(page);
    await page.goto("/exercises");
    await expect(page.locator("a.row").first()).toBeVisible();
    await shot(page, name);
    if (name === "exercises-phone") {
      const sheet = await open(browser, "create-exercise-phone", page.context());
      await sheet.goto("/exercises");
      await sheet.getByRole("button", { name: "Create an exercise" }).click();
      await expect(sheet.getByRole("dialog")).toBeVisible();
      await settle(sheet);
      await shot(sheet, "create-exercise-phone");
      await sheet.context().close();
    }
    await page.context().close();
  }

  // An exercise with history: the demo's squat.
  for (const name of ["exercise-desktop", "exercise-phone"]) {
    const page = await open(browser, name);
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Try the demo" }).click();
    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
    await page.goto("/exercises/barbell_squat");
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeVisible();
    await expect(page.locator(".chart__point").first()).toBeVisible();
    await shot(page, name);
    await page.context().close();
  }
});

test("today", async ({ browser }) => {
  const states = [
    ["today-other-day-phone", "today"],
    ["today-waiting-phone", "waiting"],
    ["today-waiting-desktop", "waiting"],
    ["today-nothing-planned-phone", "nothing"],
    ["today-nothing-planned-desktop", "nothing"],
  ] as const;
  for (const [name, kind] of states) {
    const page = await open(browser, name);
    await newAccount(page);
    await todayAs(page, kind);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      kind === "nothing" ? /^Next is/ : /^Day B/,
    );
    await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
    if (name === "today-other-day-phone") {
      await page.getByRole("button", { name: "Other day" }).click();
      await expect(page.getByRole("dialog", { name: "Other day" })).toBeVisible();
      await settle(page);
    }
    await shot(page, name);
    await page.context().close();
  }
});

// Today with history, so there are plates, blocks and last times: the demo's own day, whatever
// it offers. Also on the desktop, and on the phone without signal.
test("today with history", async ({ browser }) => {
  const page = await open(browser, "today-phone");
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
  await shot(page, "today-phone");

  for (const name of ["today-desktop", "today-offline-phone"]) {
    const other = await open(browser, name, page.context());
    await other.goto("/");
    await expect(other.locator("[aria-label='In this workout']")).toBeVisible();
    await other.waitForLoadState("networkidle");
    if (name === "today-offline-phone") {
      await other.route("**/api/v1/{today,progress/board*,workouts/prepare}", (r) => r.abort());
      await other.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await expect(other.getByText("Offline, saved here")).toBeVisible({ timeout: 30_000 });
    }
    await shot(other, name);
    await other.context().close();
  }

  await page.context().close();
});

// ---- Redesign plan 2: the workout, Finish and Sounds ----------------------------------------

// An invented day like the pictures' Day B: a hinge, a superset, a press and a one-sided timed
// hold, with substitutes for the hinge. The first workout makes the history (last time, the next
// plate) and notes pain in a press set, so the second holds the press's weight.
const DAY = "Day B";
const dayB = {
  ...planOf(DAY, [
    { exercise: "romanian_deadlift", sets: 3, reps: [8, 8], kg: "70", rest: 90 },
    {
      superset: [
        { exercise: "face_pull", reps: [12, 12], kg: "20" },
        { exercise: "side_lateral_raise", reps: [12, 12], kg: "8" },
      ],
      rounds: 2,
      rest: 60,
    },
    { exercise: "dumbbell_shoulder_press", sets: 2, reps: [12, 12], kg: "12", rest: 60 },
    { exercise: "plank", sets: 1, seconds: [30, 40], rest: 30, side: "each" },
  ]),
  substitutions: [
    { avoid: "romanian_deadlift", use: "leg_press", reason: "When the lower back needs a rest" },
    { avoid: "romanian_deadlift", use: "barbell_squat", reason: "Same bar, more for the quads" },
    { avoid: "romanian_deadlift", use: "one-arm_dumbbell_row", reason: "One arm at a time" },
  ],
};
const dayBDesktop = planOf(DAY, [
  { exercise: "romanian_deadlift", sets: 3, reps: [8, 8], kg: "70", rest: 90 },
  { exercise: "dumbbell_shoulder_press", sets: 2, reps: [12, 12], kg: "12", rest: 60 },
]);

/** The picture's size on the page already open (same scale), still, then the shot. */
async function shotAt(page: Page, name: string) {
  await page.setViewportSize(pictureSize(name));
  await settle(page);
  await shot(page, name);
}

/** Every scroller inside `selector` (and the page) scrolled to its end. */
async function scrollToEnd(page: Page, selector: string) {
  await page.evaluate((within) => {
    const root = document.querySelector(within) ?? document.body;
    for (const el of [document.scrollingElement, root, ...root.querySelectorAll("*")]) {
      if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
    }
  }, selector);
}

const liftHeading = (page: Page) => page.getByRole("heading", { level: 1 });
const setDone = (page: Page) => page.getByRole("button", { name: "Set done" });
const skipRest = (page: Page) => page.getByRole("button", { name: "Skip rest" });
const finished = (page: Page) =>
  page.getByRole("heading", { level: 1, name: `${DAY} done` });

/**
 * Sets done and rests skipped until Finish. `beforeSet` may act on Lift first (it is given the
 * exercise's name and set line); `afterSet` on the Rest that follows a set.
 */
async function workToFinish(
  page: Page,
  hooks: {
    beforeSet?: (name: string, line: string) => Promise<void>;
    afterSet?: (name: string, line: string) => Promise<void>;
  } = {},
) {
  for (;;) {
    await expect(setDone(page).or(skipRest(page)).or(finished(page))).toBeVisible();
    if (await finished(page).isVisible()) return;
    if (await skipRest(page).isVisible()) {
      await skipRest(page).click();
      continue;
    }
    const name = (await liftHeading(page).textContent()) ?? "";
    const line = (await page.locator(".lift__set").textContent()) ?? "";
    await hooks.beforeSet?.(name, line);
    await setDone(page).click();
    if (hooks.afterSet && (await skipRest(page).isVisible({ timeout: 2_000 }).catch(() => false)))
      await hooks.afterSet(name, line);
  }
}

/** Consent to pain scores, as a person gives it in Settings. */
async function consentToPain(page: Page) {
  await page.goto("/settings");
  const pain = page.getByRole("switch", { name: /^Pain scores/ });
  await pain.click();
  await expect(pain).toHaveAttribute("aria-checked", "true");
}

test("the workout on the phone", async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await open(browser, "lift-phone");
  await signUp(page, "shots-workout");
  await consentToPain(page);
  await followPlan(page, dayB);

  // The first Day B: the history, with pain 5 after the first press set.
  await page.getByRole("button", { name: "Start workout" }).click();
  await workToFinish(page, {
    afterSet: async (name, line) => {
      if (name !== "Dumbbell Shoulder Press" || line !== "Set 1 of 2") return;
      await page.getByRole("button", { name: /^Pain/ }).click();
      const sheet = page.getByRole("dialog", { name: "Pain" });
      await sheet.getByRole("button", { name: "5", exact: true }).click();
      await expect(sheet).toHaveCount(0);
    },
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  // The second: Lift with the next plate, on the phone and the small phone.
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("img", { name: /^Romanian Deadlift, .* to go$/ })).toBeVisible();
  await shotAt(page, "lift-phone");
  await shotAt(page, "lift-small-phone");
  await page.setViewportSize(pictureSize("lift-phone"));

  // Rest, and its pain sheet.
  await setDone(page).click();
  await expect(skipRest(page)).toBeVisible();
  await shotAt(page, "rest-phone");
  await page.getByRole("button", { name: /^Pain/ }).click();
  await expect(page.getByRole("dialog", { name: "Pain" })).toBeVisible();
  await shotAt(page, "rest-pain-phone");
  await page.getByRole("dialog", { name: "Pain" }).getByRole("button", { name: "Close" }).click();
  await skipRest(page).click();

  // 80 in the second set: the plate is won on Rest.
  await typeWeight(page, "80");
  await setDone(page).click();
  await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
  await shotAt(page, "rest-won-phone");
  await skipRest(page).click();

  // All sets with the second set open to fix, then its end, then Swap.
  await page.getByRole("button", { name: "All sets" }).click();
  let sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: /^2\s*80 × 8/ }).click();
  await expect(sheet.getByText("Editing")).toBeVisible();
  await shotAt(page, "allsets-phone");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: "All sets" }).click();
  sheet = page.getByRole("dialog", { name: "All sets" });
  await expect(sheet.getByRole("button", { name: "Finish workout now" })).toBeVisible();
  await settle(page);
  await scrollToEnd(page, "[role=dialog]");
  await shotAt(page, "allsets-end-phone");
  await sheet.getByRole("button", { name: "Swap exercise" }).click();
  const swap = page.getByRole("dialog", { name: "Swap" });
  await expect(swap.getByText("Leg Press")).toBeVisible();
  await shotAt(page, "swap-phone");
  await swap.getByRole("button", { name: "Cancel" }).click();
  await expect(swap).toHaveCount(0);
  if (await sheet.isVisible()) await sheet.getByRole("button", { name: "Close" }).click();

  await workToFinish(page, {
    beforeSet: async (name, line) => {
      // The superset's partner while the sync cannot reach the server: "Not synced yet".
      if (name === "Face Pull" && line.startsWith("Set 1 of 2")) {
        await page.route("**/api/v1/sync", (route) => route.abort());
      }
      if (name === "Side Lateral Raise" && line.startsWith("Set 1 of 2")) {
        await expect(page.getByText("Not synced yet")).toBeVisible();
        await shotAt(page, "lift-superset-phone");
        await page.unroute("**/api/v1/sync");
      }
      // The press held after the pain; a set added, so Finish asks to save the change.
      if (name === "Dumbbell Shoulder Press" && line === "Set 1 of 2") {
        await expect(page.getByText(/you noted pain then/)).toBeVisible();
        await shotAt(page, "lift-held-phone");
        await page.getByRole("button", { name: "All sets" }).click();
        const sets = page.getByRole("dialog", { name: "All sets" });
        await sets.getByRole("button", { name: "Add a set" }).click();
        if (await sets.isVisible()) await sets.getByRole("button", { name: "Close" }).click();
        await expect(sets).toHaveCount(0);
      }
      if (name === "Plank" && line.includes("left side")) {
        await shotAt(page, "lift-timed-phone");
      }
    },
  });

  // Finish with the plate, then its end.
  await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
  await shotAt(page, "finish-phone");
  await page.setViewportSize(pictureSize("finish-end-phone"));
  await settle(page);
  await scrollToEnd(page, "main");
  await shot(page, "finish-end-phone");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  // A third, short and lighter: Finish without a plate.
  await page.getByRole("button", { name: "Start workout" }).click();
  await typeWeight(page, "60");
  await setDone(page).click();
  await skipRest(page).click();
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Finish workout now" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(finished(page)).toBeVisible();
  await shotAt(page, "finish-no-plate-phone");
  await page.context().close();
});

test("the workout on the desktop", async ({ browser }) => {
  test.setTimeout(240_000);
  const page = await open(browser, "lift-desktop");
  await signUp(page, "shots-workout-desktop");
  await consentToPain(page);
  await followPlan(page, dayBDesktop);
  await page.getByRole("button", { name: "Start workout" }).click();
  await workToFinish(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("img", { name: /^Romanian Deadlift, .* to go$/ })).toBeVisible();
  await shotAt(page, "lift-desktop");
  await setDone(page).click();
  await expect(skipRest(page)).toBeVisible();
  await shotAt(page, "rest-desktop");
  await skipRest(page).click();
  await typeWeight(page, "80");
  await setDone(page).click();
  await skipRest(page).click();

  await page.getByRole("button", { name: "All sets" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: /^2\s*80 × 8/ }).click();
  await expect(sheet.getByText("Editing")).toBeVisible();
  await shotAt(page, "allsets-desktop");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);

  await workToFinish(page);
  await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
  await shotAt(page, "finish-desktop");
  await page.context().close();
});

test("sounds", async ({ browser }) => {
  for (const name of ["sounds-phone", "sounds-desktop"]) {
    const page = await open(browser, name);
    await signUp(page, "shots-sounds");
    await page.goto("/settings/sounds");
    await expect(page.getByRole("heading", { level: 1, name: "Sounds" })).toBeVisible();
    // As in the picture: the last seconds' ticks off.
    await page.getByRole("switch", { name: "Last 3 seconds of rest" }).click();
    await shot(page, name);
    await page.context().close();
  }
});

// The approved picture on the left, the built screen on the right, both at the picture's size.
test("side by side", async ({ browser }) => {
  const out = join(DIR!, "side-by-side");
  mkdirSync(out, { recursive: true });
  const names = readdirSync(DIR!)
    .filter((f) => f.endsWith(".png"))
    .map((f) => f.slice(0, -4));
  for (const name of names) {
    const phone = name.endsWith("-phone");
    const { width } = pictureSize(name);
    const page = await (
      await browser.newContext({
        viewport: { width: width * 2 + 72, height: 400 },
        deviceScaleFactor: phone ? 1.5 : 1,
      })
    ).newPage();
    const cell = (label: string, src: string) =>
      `<figure><figcaption>${label}</figcaption><img src="file://${src}" width="${width}"></figure>`;
    // A file page, so it may show the other files.
    const html = join(out, `${name}.html`);
    writeFileSync(
      html,
      `<!doctype html><style>body{margin:24px;display:flex;gap:24px;align-items:flex-start;font:15px system-ui;` +
        `background:#ddd}figure{margin:0}figcaption{margin-bottom:8px}` +
        `img{display:block;outline:1px solid #999}</style>` +
        cell(`Approved: ${name}`, join(PICTURES, `${name}.jpg`)) +
        cell("Built", join(DIR!, `${name}.png`)),
    );
    await page.goto(`file://${html}`);
    await page.waitForFunction(() =>
      Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0),
    );
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    await page.context().close();
    rmSync(html);
  }
});
