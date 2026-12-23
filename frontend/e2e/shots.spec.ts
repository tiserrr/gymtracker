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
// Data is invented: a new account with the sample plan, and the demo where history is needed
// (Today, an exercise). The demo's line is in no picture, so for Today the browser is told the
// account is not a demo. Today's states that depend on the weekday (a waiting workout, nothing
// planned) are made by changing the server's Today answer in the browser only, and so are the
// failures and the long Ukrainian names. Shots named `extra-*` have no approved picture. The workout's pictures come
// from an invented plan done as a person does it; "Not synced yet" is made by turning the sync
// request down in the browser only.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  type Route,
  test,
} from "@playwright/test";

import {
  apiPost,
  followPlan,
  planOf,
  readSignInLink,
  signUp,
  textSize,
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

type Size = { width: number; height: number };
type Cookies = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** A page at the picture's size, or at `size`; with `from`, signed in as that account. */
async function open(browser: Browser, name: string, from?: BrowserContext | Cookies, size?: Size) {
  const phone = name.endsWith("-phone");
  const context = await browser.newContext({
    viewport: size ?? pictureSize(name),
    deviceScaleFactor: phone ? 1.5 : 1,
    baseURL: test.info().project.use.baseURL,
    storageState: from && "storageState" in from ? await from.storageState() : from,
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

/** The browser is told the account is not a demo: the demo's line is in no approved picture. */
async function hideDemoLine(page: Page) {
  await page.context().route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const me = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...me, is_demo: false } });
  });
}

/** Signs in to a new demo account and returns its cookies. */
async function newDemo(browser: Browser): Promise<Cookies> {
  const page = await open(browser, "today-phone");
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  const cookies = await page.context().storageState();
  await page.context().close();
  return cookies;
}

// One demo for all of Today's shots: the server allows only a few per hour.
let demo: Cookies | undefined;

/** A signed-in page on the demo account, without the demo's line. Not yet anywhere. */
async function openDemo(browser: Browser, name: string, size?: Size) {
  demo ??= await newDemo(browser);
  const page = await open(browser, name, demo, size);
  await hideDemoLine(page);
  return page;
}

/** Today as `kind` says, once its list and its figures are there. */
async function showToday(page: Page, kind: "today" | "waiting" | "nothing") {
  await todayAs(page, kind);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    kind === "nothing" ? /^Next is/ : /^Day B/,
  );
  await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(page);
}

/** Every photo on the page loaded, or replaced by the initials. */
async function photosDrawn(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() =>
    Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0),
  );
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
      await shot(page, "extra-new-account-small-phone");
      await page.setViewportSize({ width: 360, height: 640 });
      await shot(page, "extra-new-account-360x640-phone");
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
    ["today-phone", "today"],
    ["today-desktop", "today"],
    ["today-other-day-phone", "today"],
    ["today-waiting-phone", "waiting"],
    ["today-waiting-desktop", "waiting"],
    ["today-nothing-planned-phone", "nothing"],
    ["today-nothing-planned-desktop", "nothing"],
  ] as const;
  for (const [name, kind] of states) {
    const page = await openDemo(browser, name);
    await showToday(page, kind);
    if (name === "today-other-day-phone") {
      await page.getByRole("button", { name: "Other day" }).click();
      await expect(page.getByRole("dialog", { name: "Other day" })).toBeVisible();
      await settle(page);
    }
    await shot(page, name);
    await page.context().close();
  }
});

/** Cuts the figures and the kept workouts off, as a phone without signal would. */
async function loseSignal(page: Page) {
  await page.route("**/api/v1/{today,progress/board*,workouts/prepare}", (r) => r.abort());
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Offline, saved here")).toBeVisible({ timeout: 30_000 });
}

test("today without signal", async ({ browser }) => {
  for (const name of ["today-offline-phone", "extra-today-offline-desktop"]) {
    const size = name.startsWith("extra") ? pictureSize("today-desktop") : undefined;
    const page = await openDemo(browser, name, size);
    await showToday(page, "today");
    await loseSignal(page);
    await shot(page, name);
    await page.context().close();
  }

  // A later day: what was kept is yesterday's, so no workout is today's.
  const page = await openDemo(browser, "extra-choose-workout-offline-phone", PHONE);
  await page.clock.install();
  await page.goto("/");
  await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
  await photosDrawn(page);
  await page.route("**/api/v1/**", (r) => r.abort());
  await page.clock.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.clock.runFor(60_000);
  await expect(page.getByRole("heading", { name: "Choose a workout" })).toBeVisible();
  await shot(page, "extra-choose-workout-offline-phone");
  await page.context().close();
});

const PHONE = { width: 390, height: 844 };

test("today at other sizes and in other words", async ({ browser }) => {
  const sizes = [
    ["extra-today-360x720-phone", { width: 360, height: 720 }],
    ["extra-today-1000", { width: 1000, height: 1400 }],
    ["extra-today-1180-desktop", { width: 1180, height: 1175 }],
  ] as const;
  for (const [name, size] of sizes) {
    const page = await openDemo(browser, name, size);
    await showToday(page, "today");
    await shot(page, name);
    await page.context().close();
  }

  // The pictures' short workout names, so the desktop's head can be compared like for like.
  const short = await openDemo(browser, "extra-today-short-names-desktop", pictureSize("today-desktop"));
  await short.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/(Day [ABC]):[^"]*/g, "$1");
    await route.fulfill({ response, body });
  });
  await short.goto("/");
  await expect(short.getByRole("heading", { level: 1, name: "Day B", exact: true })).toBeVisible();
  await expect(short.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(short);
  await shot(short, "extra-today-short-names-desktop");
  await short.context().close();

  // A browser's text size at 200%. A root font size would not move the `em` media queries.
  let page = await openDemo(browser, "extra-today-large-text-phone", PHONE);
  await showToday(page, "today");
  await textSize(page, 200);
  await shot(page, "extra-today-large-text-phone");
  await page.context().close();

  page = await openDemo(browser, "extra-today-ukrainian-names-phone", pictureSize("today-phone"));
  await ukrainianNames(page);
  await todayAs(page, "today");
  await page.goto("/");
  await expect(page.locator("[aria-label='In this workout']")).toContainText(/[а-яі]{4}/);
  await expect(page.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(page);
  await shot(page, "extra-today-ukrainian-names-phone");
  await page.context().close();
});

// Invented long names, as a person with a Ukrainian library would see them.
const UKRAINIAN = [
  "Румунська станова тяга зі штангою",
  "Жим гантелей сидячи над головою",
  "Тяга каната до обличчя на блоці",
  "Розведення гантелей у сторони стоячи",
  "Бокова планка з підніманням ноги",
  "Веслування на тренажері",
  "Горизонтальна тяга нижнього блока сидячи",
  "Жим штанги лежачи на горизонтальній лаві",
  "Присідання зі штангою на плечах",
  "Жим ногами під кутом у тренажері",
  "Тяга верхнього блока широким хватом",
  "Гіперекстензія на римському стільці",
  "Планка на передпліччях",
  "Розтягування задньої поверхні стегна",
  "Тяга штанги в нахилі широким хватом",
  "Тяга гантелі однією рукою в нахилі",
  "Розгинання рук на блоці стоячи",
  "Сідничний місток на одній нозі",
  "Підборіддя до грудей лежачи",
  "Ковзання руками вздовж стіни",
];

/** Exercise names changed in what the browser gets; a name keeps its translation everywhere. */
async function ukrainianNames(page: Page) {
  const names = new Map<string, string>();
  const translate = (value: unknown, key = "", owner?: Record<string, unknown>): unknown => {
    if (Array.isArray(value)) return value.map((v) => translate(v));
    if (value && typeof value === "object") {
      const object = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(object).map(([k, v]) => [k, translate(v, k, object)]),
      );
    }
    // An exercise's name stands beside its slug or its equipment; a workout's does not.
    if (key !== "name" || typeof value !== "string" || !owner) return value;
    if (!("slug" in owner) && !("equipment" in owner)) return value;
    if (!names.has(value)) names.set(value, UKRAINIAN[names.size % UKRAINIAN.length]!);
    return names.get(value);
  };
  for (const path of ["workouts/prepare", "progress/board*"]) {
    await page.route(`**/api/v1/${path}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: translate(await response.json()) });
    });
  }
}

test("today when something fails", async ({ browser }) => {
  for (const name of ["extra-figures-failed-phone", "extra-figures-failed-desktop"]) {
    const size = name.endsWith("desktop") ? pictureSize("today-desktop") : PHONE;
    const page = await openDemo(browser, name, size);
    await page.route("**/api/v1/progress/board*", (r) => r.fulfill({ status: 500 }));
    await todayAs(page, "today");
    await page.goto("/");
    await expect(page.locator("[aria-label='In this workout']")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 30_000 });
    await photosDrawn(page);
    await shot(page, name);
    await page.context().close();
  }

  // Start fails when this phone cannot store the new workout.
  const page = await openDemo(browser, "extra-start-failed-phone", PHONE);
  await showToday(page, "today");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /start/i })).toBeVisible();
  await shot(page, "extra-start-failed-phone");
  await page.context().close();

  const fresh = await open(browser, "extra-sample-failed-phone", undefined, PHONE);
  await setUp(fresh);
  await fresh.route("**/api/v1/plans/**", (r) =>
    r.request().method() === "POST" ? r.fulfill({ status: 500 }) : r.continue(),
  );
  await fresh.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(fresh.getByRole("alert")).toBeVisible();
  await shot(fresh, "extra-sample-failed-phone");
  await fresh.context().close();
});

test("today with a workout going on, and an empty one", async ({ browser }) => {
  // The server never hears of this workout, so the demo stays as it was for other shots.
  const page = await openDemo(browser, "extra-resume-phone", PHONE);
  await page.route("**/api/v1/sync", (r) => r.abort());
  await showToday(page, "today");
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(setDone(page)).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Last two weeks" })).toBeVisible();
  await photosDrawn(page);
  await shot(page, "extra-resume-phone");
  await page.context().close();

  const empty = await open(browser, "extra-empty-workout-phone", undefined, PHONE);
  await setUp(empty);
  await activate(empty, planOf("Invented empty day", []));
  await empty.goto("/");
  await expect(empty.getByRole("link", { name: "Open the plan" })).toBeVisible();
  await shot(empty, "extra-empty-workout-phone");
  await empty.context().close();
});

/** Imports the plan, makes it the active one and returns its id. */
async function activate(page: Page, plan: ReturnType<typeof planOf>): Promise<string> {
  const created = await apiPost<{ id: string }>(page, "/api/v1/plans/import", { document: plan });
  await apiPost(page, `/api/v1/plans/${created.id}/activate`, {});
  return created.id;
}

/** Deletes the followed plan; the workouts done under it stay. */
async function deletePlan(page: Page, planId?: string) {
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  const id =
    planId ??
    ((await (await page.request.get("/api/v1/today")).json()) as { plan_id: string }).plan_id;
  const response = await page.request.delete(`/api/v1/plans/${id}`, {
    headers: { "X-CSRF-Token": me.csrf_token },
  });
  expect(response.ok()).toBe(true);
}

test("today with history and no plan", async ({ browser }) => {
  // A demo of its own: its plan is deleted.
  const cookies = await newDemo(browser);
  const sizes = [
    ["extra-choose-plan-phone", PHONE],
    ["extra-choose-plan-desktop", pictureSize("today-desktop")],
    ["extra-choose-plan-360x720-phone", { width: 360, height: 720 }],
  ] as const;
  const owner = await open(browser, "today-phone", cookies);
  await deletePlan(owner);
  for (const [name, size] of sizes) {
    const page = await open(browser, name, cookies, size);
    await hideDemoLine(page);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: "Choose a plan to follow" }),
    ).toBeVisible();
    await shot(page, name);
    await page.context().close();
  }

  // A workout going on whose plan is gone: a third button under the plate.
  const page = await open(browser, "extra-choose-plan-resume-360x780-phone", cookies, {
    width: 360,
    height: 780,
  });
  await hideDemoLine(page);
  const planId = await activate(page, dayB);
  await page.goto("/");
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(setDone(page)).toBeVisible();
  await expect.poll(async () => activeSession(page)).not.toBeNull();
  await deletePlan(page, planId);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "Choose a plan to follow" }),
  ).toBeVisible();
  await shot(page, "extra-choose-plan-resume-360x780-phone");
  // A lower phone, where the three buttons reach the words under the plate.
  await page.setViewportSize({ width: 360, height: 720 });
  await shot(page, "extra-choose-plan-resume-360x720-phone");
  await page.context().close();
  await owner.context().close();
});

const activeSession = async (page: Page) =>
  ((await (await page.request.get("/api/v1/today")).json()) as { active_session_id: string | null })
    .active_session_id;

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

// ---- Redesign plan 3: the plan list and the history ------------------------------------------

/** One invented day of a plan with fixed weekdays. */
function day(name: string, weekday: number, notes: string, slugs: string[]) {
  const items = slugs.map((exercise) => ({ exercise, sets: 3, reps: [6, 8] as [number, number], rest: 90 }));
  return { ...planOf(name, items).workouts[0]!, weekday, notes };
}

const weekPlan = (name: string, workouts: ReturnType<typeof day>[]) => ({
  name,
  schedule: "weekdays",
  workouts,
});

const BENCH = "barbell_bench_press_-_medium_grip";
const threeDays = weekPlan("Three-day strength", [
  day("Day A", 0, "Squat, bench and rows", [
    "barbell_squat",
    BENCH,
    "bent_over_barbell_row",
    "seated_cable_rows",
    "triceps_pushdown",
    "one-arm_dumbbell_row",
  ]),
  day("Day B", 2, "Back of the legs and shoulders", [
    "romanian_deadlift",
    "dumbbell_shoulder_press",
    "face_pull",
    "side_lateral_raise",
    "plank",
    "rowing_stationary",
  ]),
  day("Day C", 4, "Leg press and pulldown", ["leg_press", "wide-grip_lat_pulldown", "plank"]),
]);

const otherPlans = [
  weekPlan("Two-day full body", [
    day("Day A", 0, "", ["barbell_squat", BENCH, "one-arm_dumbbell_row", "plank"]),
    day("Day B", 3, "", ["romanian_deadlift"]),
  ]),
  weekPlan("Hotel gym", [
    day("Day A", 0, "", ["dumbbell_shoulder_press", "one-arm_dumbbell_row"]),
    day("Day B", 3, "", ["side_lateral_raise"]),
  ]),
];

/** As the pictures: followed for twelve weeks, 32 workouts done. Changed in the browser only. */
async function followedForWeeks(page: Page) {
  type Plan = { is_active: boolean };
  const since = new Date(Date.now() - 77 * 86_400_000).toISOString();
  const longer = (plan: Plan) =>
    plan.is_active ? { ...plan, followed_since: since, workouts_done: 32 } : plan;
  await page.context().route(/\/api\/v1\/plans(\/[0-9a-f-]{36})?$/, async (route) => {
    if (!["GET", "PATCH"].includes(route.request().method())) return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = (await response.json()) as Plan | Plan[];
    await route.fulfill({ response, json: Array.isArray(body) ? body.map(longer) : longer(body) });
  });
}

async function patchPlan(page: Page, planId: string, ops: unknown[]) {
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  const plan = (await (await page.request.get(`/api/v1/plans/${planId}`)).json()) as {
    revision_id: string;
  };
  const response = await page.request.patch(`/api/v1/plans/${planId}`, {
    headers: { "X-CSRF-Token": me.csrf_token },
    data: { base_revision_id: plan.revision_id, ops },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test("plans and plan history", async ({ browser }) => {
  const page = await open(browser, "plans-phone");
  await setUp(page);
  const planId = await activate(page, threeDays as ReturnType<typeof planOf>);
  for (const other of otherPlans) {
    await apiPost(page, "/api/v1/plans/import", { document: other });
  }
  const b = threeDays.workouts[1]!;
  const items = b.sections[0]!.items as { id: string }[];
  await patchPlan(page, planId, [{ op: "update", id: "plan", fields: { notes: "Invented." } }]);
  await patchPlan(page, planId, [{ op: "update", id: items[2]!.id, fields: { cues: "Elbows high" } }]);
  await patchPlan(page, planId, [{ op: "update", id: items[0]!.id, fields: { cues: "Hips back" } }]);

  for (const name of ["plans-phone", "plans-desktop"]) {
    const list = await open(browser, name, page.context());
    await followedForWeeks(list);
    await list.goto("/plans");
    await expect(list.getByText(/Week 12, 32 workouts done/)).toBeVisible();
    await photosDrawn(list);
    await shot(list, name);
    await list.context().close();
  }

  // An assistant's change with its reason, and times as in the picture: in the browser only.
  const asPictured = async (route: Route) => {
    const response = await route.fetch();
    const revisions = (await response.json()) as Record<string, unknown>[];
    const ago = [86 * 24, 37 * 24, 26, 2];
    revisions.forEach((r, i) => (r.created_at = new Date(Date.now() - ago[i]! * 3_600_000).toISOString()));
    Object.assign(revisions[2]!, {
      actor_kind: "agent",
      actor_label: "Your assistant",
      reason: "Two weeks at the top of the range",
    });
    await route.fulfill({ response, json: revisions });
  };
  for (const name of ["plan-history-phone", "plan-history-desktop"]) {
    const history = await open(browser, name, page.context());
    await history.context().route("**/revisions", asPictured);
    await history.goto(`/plan/${planId}/history`);
    await expect(history.getByRole("button", { name: /^Undo/ }).first()).toBeVisible();
    await shot(history, name);
    await history.context().close();
  }

  // States without a picture: the undo conflict, the settings sheet, long names at 200% text.
  await patchPlan(page, planId, [{ op: "update", id: items[2]!.id, fields: { cues: "Slow" } }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/plan/${planId}/history`);
  await page.getByRole("button", { name: /^Undo/ }).nth(2).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await settle(page);
  await shot(page, "extra-undo-conflict-phone");
  await page.keyboard.press("Escape");
  await page.goto(`/plan/${planId}`);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Plan settings" }).click();
  await settle(page);
  await shot(page, "extra-plan-settings-phone");

  await apiPost(page, "/api/v1/plans/import", {
    document: weekPlan("Тренування для всього тіла з дуже довгою назвою плану на тиж", [
      day("День перший, присідання та жим лежачи з довгою назвою", 0, "", ["barbell_squat"]),
    ]),
  });
  await page.goto("/plans");
  await page.getByRole("button", { name: /^More for Three/ }).click();
  await shot(page, "extra-plans-menu-phone");
  await page.keyboard.press("Escape");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.screenshot({ path: join(DIR!, "extra-plans-large-text-phone.png"), fullPage: true });
  await page.context().close();
});

// ---- Redesign plan 3: the plan's week --------------------------------------------------------

type Figures = [exercise: string, sets: number, reps: [number, number], kg: string | undefined];

/** The pictures' week, with its figures. */
function pictureWeek() {
  const lifts = (rows: Figures[]) =>
    rows.map(([exercise, sets, reps, kg]) => ({ exercise, sets, reps, kg, rest: 120 }));
  const workout = (name: string, weekday: number, items: Parameters<typeof planOf>[1]) => ({
    ...planOf(name, items).workouts[0]!,
    weekday,
    notes: "",
  });
  return weekPlan("Three-day strength", [
    workout(
      "Day A",
      0,
      lifts([
        ["barbell_squat", 3, [6, 8], "90"],
        [BENCH, 3, [6, 8], "55"],
        ["bent_over_barbell_row", 3, [6, 8], "47.5"],
        ["seated_cable_rows", 3, [12, 15], "42.5"],
        ["triceps_pushdown", 3, [12, 15], "25"],
        ["one-arm_dumbbell_row", 3, [10, 12], "24"],
      ]),
    ),
    workout("Day B", 2, [
      ...lifts([
        ["romanian_deadlift", 3, [6, 8], "65"],
        ["dumbbell_shoulder_press", 3, [12, 15], "16"],
        ["face_pull", 3, [12, 15], "20"],
        ["side_lateral_raise", 3, [12, 15], "8"],
      ]),
      { exercise: "plank", sets: 2, seconds: [40, 40], rest: 60 },
      { exercise: "rowing_stationary", sets: 4, seconds: [60, 60], rest: 60 },
    ]),
    workout("Day C", 4, [
      ...lifts([
        ["leg_press", 3, [12, 15], "130"],
        ["wide-grip_lat_pulldown", 3, [6, 8], "50"],
      ]),
      { exercise: "plank", sets: 2, seconds: [50, 50], rest: 60 },
    ]),
  ]);
}

/** The deadlift has gone up from its first 65 kg, as in the pictures; in the browser only. */
async function deadliftAt75(page: Page) {
  await page.context().route("**/api/v1/workouts/prepare", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      items: { exercise?: { slug: string }; suggestion?: object; marks?: object }[];
    };
    for (const item of body.items) {
      if (item.exercise?.slug !== "romanian_deadlift") continue;
      const sets = Array.from({ length: 3 }, () => ({ kg: "75.000", reps: 8 }));
      item.suggestion = { ...item.suggestion, reason: "increase", sets };
      item.marks = { ...item.marks, start_kg: "65.000", left_kg: "75.000", right_kg: "75.000", sessions: 8 };
    }
    await route.fulfill({ response, json: body });
  });
}

/** Closes a page whose answers are changed on their way: one may still be coming. */
async function closeView(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" }); // the page's own are not the context's
  await page.context().unrouteAll({ behavior: "ignoreErrors" });
  await page.context().close();
}

test("the plan's week", async ({ browser }) => {
  const page = await open(browser, "week-phone");
  await setUp(page);
  const planId = await activate(page, pictureWeek() as ReturnType<typeof planOf>);

  /** The week at the picture's size; its shot is taken once every photo and figure is there. */
  const week = async (name: string, size?: Size) => {
    const view = await open(browser, name, page.context(), size);
    await followedForWeeks(view);
    await deadliftAt75(view);
    await todayAs(view, "today");
    await view.goto(`/plan/${planId}`);
    await expect(view.getByText("3 × 6–8, 75 kg")).toBeVisible();
    await photosDrawn(view);
    return view;
  };
  // The computer's week first: what the phone does below changes the plan.
  const first = await week("week-desktop");
  await shot(first, "week-desktop");
  await closeView(first);

  const phone = await week("week-phone");
  await shot(phone, "week-phone");
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.getByRole("button", { name: /^Romanian Deadlift/ }).click();
  // The picture has the top of the week behind the sheet.
  await phone.evaluate(() => window.scrollTo(0, 0));
  await settle(phone);
  await shot(phone, "edit-exercise-phone");
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await phone.getByRole("dialog").screenshot({ path: join(DIR!, "extra-exercise-details-phone.png") });
  await phone.getByRole("button", { name: "Close" }).click();
  await phone.getByRole("button", { name: "Edit" }).click();
  await shot(phone, "extra-week-edit-phone");
  await phone.setViewportSize({ width: 390, height: 2600 });
  await shot(phone, "extra-week-edit-whole-phone");
  await phone.setViewportSize({ width: 390, height: 844 });

  // A superset of the face pull and the lateral raise, made as a person does it.
  await phone.getByRole("button", { name: /^Face Pull/ }).click();
  await phone.getByRole("button", { name: /^Make a superset with/ }).click();
  await expect(phone.getByRole("button", { name: "Split superset" })).toBeVisible();
  await settle(phone);
  await shot(phone, "extra-superset-phone");
  await phone.getByRole("button", { name: "Close" }).click();
  await phone.getByRole("button", { name: "Done" }).click();
  await settle(phone);
  await shot(phone, "extra-week-superset-phone");

  // One squat set set apart from the others.
  await phone.getByRole("button", { name: /^Barbell Squat/ }).click();
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await phone.getByRole("group", { name: /Set 1/ }).getByLabel("Most reps").fill("12");
  await phone.keyboard.press("Tab");
  await expect(phone.getByRole("button", { name: /Different in each set/ })).toBeVisible();
  await phone.getByRole("button", { name: "Warm-up, increase, single sets" }).click();
  await settle(phone);
  await shot(phone, "extra-different-sets-phone");
  await closeView(phone);

  const desktop = await week("week-desktop");
  await desktop.getByRole("button", { name: /^Sets/ }).click();
  await desktop.getByRole("button", { name: /^Move .* down$/ }).click();
  await shot(desktop, "extra-week-arrows-desktop");
  await closeView(desktop);

  // Long names, in Ukrainian and with text at 200%, on the smallest phone and at 1100.
  const long = weekPlan("Тренування для всього тіла з дуже довгою назвою плану на тиж", [
    day("День перший, присідання та жим лежачи з довгою назвою", 0, "", ["barbell_squat", BENCH]),
    day("День другий", 2, "", ["romanian_deadlift"]),
    day("День третій", 3, "", ["plank"]),
    day("День четвертий", 5, "", ["leg_press"]),
  ]);
  const longId = await activate(page, long as ReturnType<typeof planOf>);
  for (const [name, size] of [
    ["extra-week-long-phone", { width: 375, height: 812 }],
    ["extra-week-long-desktop", { width: 1100, height: 900 }],
  ] as const) {
    const view = await open(browser, name, page.context(), size);
    await view.goto(`/plan/${longId}`);
    // In the week: on a computer the library has it too.
    await expect(view.locator("[data-item-id]", { hasText: "Romanian Deadlift" })).toBeVisible();
    await photosDrawn(view);
    if (name.endsWith("phone")) {
      await view.getByRole("button", { name: "Edit" }).click();
      await view.addStyleTag({ content: "html { font-size: 200% }" });
    }
    await view.screenshot({ path: join(DIR!, `${name}.png`), fullPage: true });
    if (name.endsWith("phone")) {
      await view.getByRole("button", { name: /^Romanian Deadlift/ }).click();
      await settle(view);
      await shot(view, "extra-exercise-large-text-phone");
    }
    await view.context().close();
  }
  await page.context().close();
});

// The approved picture on the left, the built screen on the right, both at the picture's size.
test("side by side", async ({ browser }) => {
  const out = join(DIR!, "side-by-side");
  mkdirSync(out, { recursive: true });
  const names = readdirSync(DIR!)
    .filter((f) => f.endsWith(".png"))
    .map((f) => f.slice(0, -4))
    // Only those with an approved picture to stand beside.
    .filter((name) => existsSync(join(PICTURES, `${name}.jpg`)));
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
