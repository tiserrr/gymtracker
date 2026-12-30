// What `all-screens.spec.ts` (every approved screen) and `shots.spec.ts` (pictures of the states
// that have no approved picture) both need: windows at the approved pictures' sizes, the accounts,
// the fakes and the invented plans.
//
// Data is invented: a new account with the sample plan, and the demo where history is needed.
// The demo's line is in no picture, so the browser is told the account is not a demo. States that
// depend on the weekday (a waiting workout, nothing planned) are made by changing the server's
// Today answer in the browser only.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type Browser, type BrowserContext, expect, type Page, type Route, test } from "@playwright/test";

import { apiPost, planOf, readSignInLink, settle, usualFont } from "./helpers";

/** Where the pictures go; unset, none are written to disk. */
export const DIR = process.env.SHOTS_DIR;
// Playwright runs from frontend/.
export const PICTURES = resolve("../docs/design/redesign/screens");
// The library photos the pictures were drawn with, named "<exercise>_<n>.jpg".
const PHOTOS = resolve("../docs/design/redesign/source/ph");

export const PHONE = { width: 390, height: 844 };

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
export function pictureSize(name: string) {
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

export type Size = { width: number; height: number };
type Cookies = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * A page at the picture's size, or at `size`; with `from`, signed in as that account. It draws
 * with Arial, so lines wrap the same on every machine; a run for pictures keeps the device's own
 * font, the one the approved pictures are drawn with. `timezoneId`: where it is, if that matters; an
 * account made in it lives there.
 */
export async function open(
  browser: Browser,
  name: string,
  from?: BrowserContext | Cookies,
  size?: Size,
  timezoneId?: string,
) {
  const phone = name.endsWith("-phone");
  const context = await browser.newContext({
    viewport: size ?? pictureSize(name),
    deviceScaleFactor: phone ? 1.5 : 1,
    timezoneId,
    baseURL: test.info().project.use.baseURL,
    storageState: from && "storageState" in from ? await from.storageState() : from,
  });
  await servePhotos(context);
  const page = await context.newPage();
  if (!DIR) await usualFont(page);
  return page;
}

/** Fonts, pictures and the 400 ms loading delay are in, and nothing moves. */
export async function still(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
  await settle(page);
}

export async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
}

/** An account that went through setup and has no plan yet. */
export async function setUp(page: Page) {
  await signIn(page, `shots-${Date.now()}-${Math.round(Math.random() * 1e6)}@example.test`);
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
}

/** An account that went through setup and follows the sample plan. */
export async function newAccount(page: Page) {
  await setUp(page);
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
}

/** The browser is told the account is not a demo: the demo's line is in no approved picture. */
export async function hideDemoLine(page: Page) {
  await page.context().route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const me = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...me, is_demo: false } });
  });
}

/** Signs in to a new demo account and returns its cookies. */
export async function newDemo(browser: Browser): Promise<Cookies> {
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
export async function openDemo(browser: Browser, name: string, size?: Size) {
  demo ??= await newDemo(browser);
  const page = await open(browser, name, demo, size);
  await hideDemoLine(page);
  return page;
}

/** Today as `kind` says, once its list and its figures are there. */
export async function showToday(page: Page, kind: "today" | "waiting" | "nothing") {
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
export async function photosDrawn(page: Page) {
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
export function thisWeek(weekday: number): string {
  const day = new Date();
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7) + weekday);
  return day.toLocaleDateString("en-CA");
}

/**
 * Today as on a Wednesday or a Thursday of the sample plan (Day A Monday, Day B Wednesday,
 * Day C Friday): "today" offers Day B on its day, "waiting" offers it the day after, "nothing"
 * has Day A and Day B done and Day C next. `shortNames` cuts each workout's name to "Day B", as
 * the pictures have it: here, since two fakes of one answer do not chain.
 */
export async function todayAs(
  page: Page,
  kind: "today" | "waiting" | "nothing",
  shortNames = false,
) {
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
    const text = JSON.stringify(body);
    await route.fulfill({
      response,
      body: shortNames ? text.replace(/(Day [ABC]):[^"]*/g, "$1") : text,
    });
  });
}

/** Cuts the figures and the kept workouts off, as a phone without signal would. */
export async function loseSignal(page: Page) {
  await page.route("**/api/v1/{today,progress/board*,workouts/prepare}", (r) => r.abort());
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Offline, saved here")).toBeVisible({ timeout: 30_000 });
}

/** Imports the plan, makes it the active one and returns its id. */
export async function activate(page: Page, plan: ReturnType<typeof planOf>): Promise<string> {
  const created = await apiPost<{ id: string }>(page, "/api/v1/plans/import", { document: plan });
  await apiPost(page, `/api/v1/plans/${created.id}/activate`, {});
  return created.id;
}

// An invented day like the pictures' Day B: a hinge, a superset, a press and a one-sided timed
// hold, with substitutes for the hinge. The first workout makes the history (last time, the next
// plate) and notes pain in a press set, so the second holds the press's weight.
export const DAY = "Day B";
export const dayB = {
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
export const dayBDesktop = planOf(DAY, [
  { exercise: "romanian_deadlift", sets: 3, reps: [8, 8], kg: "70", rest: 90 },
  { exercise: "dumbbell_shoulder_press", sets: 2, reps: [12, 12], kg: "12", rest: 60 },
]);

/** The picture's size on the page already open (same scale). */
export async function atSize(page: Page, name: string) {
  await page.setViewportSize(pictureSize(name));
  await settle(page);
}

/** Every scroller inside `selector` (and the page) scrolled to its end. */
export async function scrollToEnd(page: Page, selector: string) {
  await page.evaluate((within) => {
    const root = document.querySelector(within) ?? document.body;
    for (const el of [document.scrollingElement, root, ...root.querySelectorAll("*")]) {
      if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
    }
  }, selector);
}

export const liftHeading = (page: Page) => page.getByRole("heading", { level: 1 });
export const setDone = (page: Page) => page.getByRole("button", { name: "Set done" });
export const skipRest = (page: Page) => page.getByRole("button", { name: "Skip rest" });
export const finished = (page: Page) =>
  page.getByRole("heading", { level: 1, name: `${DAY} done` });

/**
 * Sets done and rests skipped until Finish. `beforeSet` may act on Lift first (it is given the
 * exercise's name and set line); `afterSet` on the Rest that follows a set.
 */
export async function workToFinish(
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
    const line = (await page.locator(".lift__lines p").allTextContents()).join(", ");
    await hooks.beforeSet?.(name, line);
    await setDone(page).click();
    if (hooks.afterSet && (await skipRest(page).isVisible({ timeout: 2_000 }).catch(() => false)))
      await hooks.afterSet(name, line);
  }
}

/** Consent to pain scores, as a person gives it in Settings. */
export async function consentToPain(page: Page) {
  await page.goto("/settings");
  const pain = page.getByRole("switch", { name: /^Pain scores/ });
  await pain.click();
  await expect(pain).toHaveAttribute("aria-checked", "true");
}

// ---- Redesign plan 3: the plan list and the history ------------------------------------------

/** One invented day of a plan with fixed weekdays. */
export function day(name: string, weekday: number, notes: string, slugs: string[]) {
  const items = slugs.map((exercise) => ({ exercise, sets: 3, reps: [6, 8] as [number, number], rest: 90 }));
  return { ...planOf(name, items).workouts[0]!, weekday, notes };
}

export const weekPlan = (name: string, workouts: ReturnType<typeof day>[]) => ({
  name,
  schedule: "weekdays",
  workouts,
});

export const BENCH = "barbell_bench_press_-_medium_grip";
export const threeDays = weekPlan("Three-day strength", [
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

export const otherPlans = [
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
export async function followedForWeeks(page: Page) {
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

export async function patchPlan(page: Page, planId: string, ops: unknown[]) {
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

// ---- Redesign plan 3: the plan's week --------------------------------------------------------

type Figures = [exercise: string, sets: number, reps: [number, number], kg: string | undefined];

/** The pictures' week, with its figures. */
export function pictureWeek() {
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
export async function closeView(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" }); // the page's own are not the context's
  await page.context().unrouteAll({ behavior: "ignoreErrors" });
  await page.context().close();
}


/** The three-day plan followed, two more beside it, and a history of three changes to it. */
export async function plansWithHistory(browser: Browser) {
  const page = await open(browser, "plans-phone");
  await setUp(page);
  const planId = await activate(page, threeDays as ReturnType<typeof planOf>);
  for (const other of otherPlans) {
    await apiPost(page, "/api/v1/plans/import", { document: other });
  }
  const items = threeDays.workouts[1]!.sections[0]!.items as { id: string }[];
  await patchPlan(page, planId, [{ op: "update", id: "plan", fields: { notes: "Invented." } }]);
  await patchPlan(page, planId, [{ op: "update", id: items[2]!.id, fields: { cues: "Elbows high" } }]);
  await patchPlan(page, planId, [{ op: "update", id: items[0]!.id, fields: { cues: "Hips back" } }]);
  return { page, planId, items };
}

/** The pictures' week of an account that follows it, once every photo and figure is there. */
export async function openWeek(
  browser: Browser,
  from: BrowserContext,
  planId: string,
  name: string,
  size?: Size,
) {
  const view = await open(browser, name, from, size);
  await followedForWeeks(view);
  await deadliftAt75(view);
  await todayAs(view, "today");
  await view.goto(`/plan/${planId}`);
  await expect(view.getByText("3 × 6–8, 75 kg")).toBeVisible();
  await photosDrawn(view);
  return view;
}

/** An assistant's change with its reason, and times as in the history pictures: in the browser only. */
export async function asPictured(route: Route) {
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
}
