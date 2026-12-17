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
// made by changing the server's Today answer in the browser only.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";

import { readSignInLink } from "./helpers";

const DIR = process.env.SHOTS_DIR;
// Playwright runs from frontend/.
const PICTURES = resolve("../docs/design/redesign/screens");

test.skip(!DIR, "Set SHOTS_DIR to take the pictures.");
test.describe.configure({ mode: "serial" });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** A JPEG's height in pixels, from its start-of-frame marker. */
function jpegHeight(file: string): number {
  const bytes = readFileSync(file);
  let at = 2;
  while (at < bytes.length) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) return bytes.readUInt16BE(at + 5);
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error(`no size in ${file}`);
}

/** The approved picture's size in CSS pixels. */
function pictureSize(name: string) {
  const phone = name.endsWith("-phone");
  const scale = phone ? 1.5 : 1;
  const height = Math.round(jpegHeight(join(PICTURES, `${name}.jpg`)) / scale);
  return { width: phone ? PHONE.width : DESKTOP.width, height };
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

/** An account that went through setup and follows the sample plan. */
async function newAccount(page: Page) {
  await signIn(page, `shots-${Date.now()}-${Math.round(Math.random() * 1e6)}@example.test`);
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Try the reference plan" }).click();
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

test("settings and exercises", async ({ browser }) => {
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
    await expect(page.getByRole("list", { name: /./ }).first()).toBeVisible();
    if (name === "today-other-day-phone") {
      await page.getByRole("button", { name: "Other day" }).click();
      await expect(page.getByRole("dialog", { name: "Other day" })).toBeVisible();
      await settle(page);
    }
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
    const width = phone ? PHONE.width : DESKTOP.width;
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
