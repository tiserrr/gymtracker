// Every approved screen (spec redesign §9), one for each name in
// `docs/design/redesign/source/list.mjs`: it opens in the state that name stands for, axe is
// clean, nothing scrolls sideways, and its picture is attached to the test. Then Today, Progress
// and the workout with long exercise names. Part of `make e2e` (the `look` project).
//
// Pictures to compare with the approved ones: with SHOTS_DIR set, they are written there, and
// `side-by-side/` gets the approved picture on the left and the built screen on the right, e.g.
//
//   SHOTS_DIR=/some/folder pnpm exec playwright test all-screens --project look --no-deps
//
// Each picture is taken at its own size: `-phone` 390 wide at 1.5× (as the pictures are drawn),
// `-desktop` 1440 wide, as tall as the approved picture, so the floating tab bar and Start land
// where they do in the picture. Data is invented (see `screens.ts`).
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Browser, expect, type Page, test } from "@playwright/test";

// The list the approved pictures are drawn from; a plain script, without types.
// @ts-expect-error no declaration file
import { LIST } from "../../docs/design/redesign/source/list.mjs";
import { startAgent } from "./agent";
import {
  apiPost,
  createExercise,
  expectNoAxeViolations,
  followPlan,
  overlappingText,
  planOf,
  readSignInLink,
  signUp,
  syncDone,
  typeWeight,
} from "./helpers";
import { olderHistory, picturedTimes, withClaude } from "./pictured-agent";
import {
  activate,
  asPictured,
  atSize,
  BENCH,
  closeView,
  consentToPain,
  dayB,
  dayBDesktop,
  DIR,
  finished,
  followedForWeeks,
  liftHeading,
  loseSignal,
  newAccount,
  open,
  openDemo,
  openWeek,
  photosDrawn,
  pictureSize,
  PICTURES,
  pictureWeek,
  plansWithHistory,
  scrollToEnd,
  setDone,
  setUp,
  showToday,
  signIn,
  skipRest,
  still,
  todayAs,
  workToFinish,
} from "./screens";

const APPROVED = (LIST as [string, ...unknown[]][]).map(([name]) => name);

/** Opens one screen: `bring` puts a page in its state and asserts what only that state shows. */
type Show = (name: string, bring: () => Promise<Page>) => Promise<void>;

interface Group {
  title: string;
  screens: string[];
  run: (show: Show, browser: Browser) => Promise<void>;
}

/** In the page: what is cut off inside its own box, or lies on or against its neighbour. */
function crowded(): string[] {
  const faults: string[] = [];
  const box = (el: Element) => el.getBoundingClientRect();
  // A table scrolls inside itself, so a column pushed out of sight leaves the page as wide.
  for (const table of document.querySelectorAll("table")) {
    for (const el of [table, table.parentElement!]) {
      if (el.clientWidth > 1 && el.scrollWidth > el.clientWidth) faults.push(`table: ${el.textContent!.slice(0, 40)}`);
    }
  }
  for (const value of document.querySelectorAll<SVGTextElement>(".chart__value")) {
    const a = box(value);
    const on = [...value.ownerSVGElement!.querySelectorAll(".chart__column")].some((column) => {
      const b = box(column);
      return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    });
    if (on) faults.push(`value on a column: ${value.textContent}`);
  }
  for (const row of document.querySelectorAll(".improved li")) {
    const name = box(row.querySelector(".improved__name")!);
    if (name.top - box(row).top < 6 || box(row).bottom - name.bottom < 6) faults.push(`tight row: ${row.textContent}`);
  }
  // The words themselves, not their boxes, which may stand side by side with nothing between.
  const linesOf = (el: Element) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].filter((line) => line.width > 0);
  };
  for (const name of document.querySelectorAll(".progress-names tbody th:first-child")) {
    const row = box(name.parentElement!);
    const lines = linesOf(name);
    const top = Math.min(...lines.map((line) => line.top)) - row.top;
    const bottom = row.bottom - Math.max(...lines.map((line) => line.bottom));
    if (top < 6 || bottom < 6) faults.push(`tight row: ${name.textContent}`);
  }
  const words = [...document.querySelectorAll(".collection__caption")].map((caption) => {
    const lines = linesOf(caption);
    return {
      text: caption.textContent,
      top: box(caption).top,
      left: Math.min(...lines.map((line) => line.left)),
      right: Math.max(...lines.map((line) => line.right)),
    };
  });
  words.slice(1).forEach((next, i) => {
    const before = words[i]!;
    if (Math.abs(next.top - before.top) < 1 && next.left - before.right < 8) {
      faults.push(`captions ${Math.round(next.left - before.right)} px apart: ${before.text} | ${next.text}`);
    }
  });
  return faults;
}

/** Still, accessible, no wider than its window; its picture goes with the test. */
async function check(page: Page, name: string) {
  await still(page);
  await expectNoAxeViolations(page);
  const wider = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wider, "sideways scroll, px").toBeLessThanOrEqual(0);
  // What the page's width cannot show, told softly so that one run names every screen at fault.
  expect.soft(await page.evaluate(crowded), name).toEqual([]);
  const picture = await page.screenshot();
  await test.info().attach(name, { body: picture, contentType: "image/png" });
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(join(DIR, `${name}.png`), picture);
  if (APPROVED.includes(name)) await sideBySide(page.context().browser()!, name);
}

/** The approved picture on the left, the built screen on the right, both at the picture's size. */
async function sideBySide(browser: Browser, name: string) {
  const out = join(DIR!, "side-by-side");
  mkdirSync(out, { recursive: true });
  const { width } = pictureSize(name);
  const context = await browser.newContext({
    viewport: { width: width * 2 + 72, height: 400 },
    deviceScaleFactor: name.endsWith("-phone") ? 1.5 : 1,
  });
  const page = await context.newPage();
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
  await context.close();
  rmSync(html);
}

const h1 = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name });
const h2 = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 2, name });
/** A section's heading on Progress. */
const section = (page: Page, name: string | RegExp) => page.getByRole("heading", { name });

// ---- Signed out, a new account, and what an account without history has -----------------------

const signedOut: Group = {
  title: "signed out, setup and the first day",
  screens: [
    "sign-in-desktop",
    "sign-in-phone",
    "link-expired-phone",
    "check-email-phone",
    "setup-desktop",
    "setup-phone",
    "new-account-desktop",
    "new-account-phone",
  ],
  async run(show, browser) {
    for (const name of ["sign-in-desktop", "sign-in-phone"]) {
      await show(name, async () => {
        const page = await open(browser, name);
        await page.goto("/sign-in");
        await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
        return page;
      });
    }
    await show("link-expired-phone", async () => {
      const page = await open(browser, "link-expired-phone");
      await page.goto("/auth/verify#token=not-a-real-token");
      await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
      return page;
    });
    await show("check-email-phone", async () => {
      const page = await open(browser, "check-email-phone");
      await page.goto("/sign-in");
      await page.getByLabel("Email").fill(`screens-${Date.now()}@example.test`);
      await page.getByRole("button", { name: "Email me a sign-in link" }).click();
      await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
      return page;
    });
    for (const name of ["setup-desktop", "setup-phone"]) {
      await show(name, async () => {
        const page = await open(browser, name);
        await signIn(page, `screens-setup-${Date.now()}-${name}@example.test`);
        await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
        return page;
      });
    }
    for (const name of ["new-account-desktop", "new-account-phone"]) {
      await show(name, async () => {
        const page = await open(browser, name);
        await setUp(page);
        await expect(h1(page, "Your first plate is waiting")).toBeVisible();
        return page;
      });
    }
  },
};

const settingsAndExercises: Group = {
  title: "settings, sounds and the exercises",
  screens: [
    "settings-desktop",
    "settings-phone",
    "delete-account-phone",
    "sounds-phone",
    "sounds-desktop",
    "exercises-desktop",
    "exercises-phone",
    "create-exercise-phone",
  ],
  async run(show, browser) {
    const owner = await open(browser, "settings-phone");
    await newAccount(owner);
    const at = async (name: string, path: string) => {
      const page = await open(browser, name, owner.context());
      await page.goto(path);
      return page;
    };
    for (const name of ["settings-desktop", "settings-phone"]) {
      await show(name, async () => {
        const page = await at(name, "/settings");
        await expect(h1(page, "Settings")).toBeVisible();
        return page;
      });
    }
    await show("delete-account-phone", async () => {
      const page = await at("delete-account-phone", "/settings");
      await page.getByRole("button", { name: "Delete my account" }).click();
      await expect(page.getByRole("dialog", { name: "Delete my account" })).toBeVisible();
      return page;
    });
    // As in the picture: the last seconds' ticks off. The choice is the device's, so each window
    // makes it.
    for (const name of ["sounds-phone", "sounds-desktop"]) {
      await show(name, async () => {
        const page = await at(name, "/settings/sounds");
        await expect(h1(page, "Sounds")).toBeVisible();
        const ticks = page.getByRole("switch", { name: "Last 3 seconds of rest" });
        await ticks.click();
        await expect(ticks).toHaveAttribute("aria-checked", "false");
        return page;
      });
    }
    for (const name of ["exercises-desktop", "exercises-phone"]) {
      await show(name, async () => {
        const page = await at(name, "/exercises");
        await expect(page.locator("a.row").first()).toBeVisible();
        return page;
      });
    }
    await show("create-exercise-phone", async () => {
      const page = await at("create-exercise-phone", "/exercises");
      await page.getByRole("button", { name: "Create an exercise" }).click();
      await expect(page.getByRole("dialog", { name: /exercise/i })).toBeVisible();
      return page;
    });
  },
};

const plans: Group = {
  title: "the plan list and a plan's history",
  screens: ["plans-phone", "plans-desktop", "plan-history-phone", "plan-history-desktop"],
  async run(show, browser) {
    const { page: owner, planId } = await plansWithHistory(browser);
    for (const name of ["plans-phone", "plans-desktop"]) {
      await show(name, async () => {
        const page = await open(browser, name, owner.context());
        await followedForWeeks(page);
        await page.goto("/plans");
        await expect(page.getByText(/Week 12, 32 workouts done/)).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    for (const name of ["plan-history-phone", "plan-history-desktop"]) {
      await show(name, async () => {
        const page = await open(browser, name, owner.context());
        await page.context().route("**/revisions", asPictured);
        await page.goto(`/plan/${planId}/history`);
        await expect(page.getByRole("button", { name: /^Undo/ }).first()).toBeVisible();
        await expect(page.getByText("Two weeks at the top of the range")).toBeVisible();
        return page;
      });
    }
  },
};

const week: Group = {
  title: "the plan's week and an exercise in it",
  screens: ["week-desktop", "week-phone", "edit-exercise-phone", "swap-phone"],
  async run(show, browser) {
    const owner = await open(browser, "week-phone");
    await setUp(owner);
    const planId = await activate(owner, pictureWeek() as ReturnType<typeof planOf>);
    for (const name of ["week-desktop", "week-phone"]) {
      await show(name, () => openWeek(browser, owner.context(), planId, name));
    }
    await show("edit-exercise-phone", async () => {
      const page = await openWeek(browser, owner.context(), planId, "edit-exercise-phone");
      await page.getByRole("button", { name: /^Romanian Deadlift/ }).click();
      await expect(
        page.getByRole("dialog").getByRole("button", { name: "Warm-up, increase, single sets" }),
      ).toBeVisible();
      // The picture has the top of the week behind the sheet.
      await page.evaluate(() => window.scrollTo(0, 0));
      return page;
    });
    // The plan's own Swap, among its substitutes. (Its picture was drawn over the workout.)
    await show("swap-phone", async () => {
      const page = await openWeek(browser, owner.context(), planId, "swap-phone");
      await page.getByRole("button", { name: /^Romanian Deadlift/ }).click();
      await page.getByRole("dialog").getByRole("button", { name: /^Swap/ }).first().click();
      await expect(page.getByRole("heading", { name: "Instead of Romanian Deadlift" })).toBeVisible();
      return page;
    });
  },
};

// ---- The demo: Today, an exercise and Progress with a history ---------------------------------
// One demo for all of them (the server gives few per hour), so these run one after another.

const today: Group = {
  title: "Today, on the demo",
  screens: [
    "today-desktop",
    "today-waiting-desktop",
    "today-nothing-planned-desktop",
    "today-phone",
    "today-waiting-phone",
    "today-nothing-planned-phone",
    "today-other-day-phone",
    "today-offline-phone",
  ],
  async run(show, browser) {
    const states = [
      ["today-phone", "today"],
      ["today-desktop", "today"],
      ["today-waiting-phone", "waiting"],
      ["today-waiting-desktop", "waiting"],
      ["today-nothing-planned-phone", "nothing"],
      ["today-nothing-planned-desktop", "nothing"],
    ] as const;
    for (const [name, kind] of states) {
      await show(name, async () => {
        const page = await openDemo(browser, name);
        await showToday(page, kind);
        await expect(page.getByText(/^Ready when you are\./)).toHaveCount(kind === "waiting" ? 1 : 0);
        return page;
      });
    }
    await show("today-other-day-phone", async () => {
      const page = await openDemo(browser, "today-other-day-phone");
      await showToday(page, "today");
      await page.getByRole("button", { name: "Other day" }).click();
      await expect(page.getByRole("dialog", { name: "Other day" })).toBeVisible();
      return page;
    });
    await show("today-offline-phone", async () => {
      const page = await openDemo(browser, "today-offline-phone");
      await showToday(page, "today");
      await loseSignal(page);
      return page;
    });
  },
};

const exercise: Group = {
  title: "an exercise with its history, on the demo",
  screens: ["exercise-desktop", "exercise-phone"],
  async run(show, browser) {
    for (const name of ["exercise-desktop", "exercise-phone"]) {
      await show(name, async () => {
        const page = await openDemo(browser, name);
        await page.goto("/exercises/barbell_squat");
        await expect(h1(page, "Barbell Squat")).toBeVisible();
        await expect(page.locator(".chart__point").first()).toBeVisible();
        return page;
      });
    }
  },
};

/** What the Compare picture says, invented: the demo's own months differ from day to day. */
const figures = (kg: number, reps: number) => ({
  kg: String(kg),
  reps,
  seconds: null,
  meters: null,
});
const COMPARISON = {
  now: { first: "2026-11-01", last: "2026-11-16" },
  before: { first: "2026-10-01", last: "2026-10-16" },
  totals_now: { workouts: 7, sets: 138, volume_kg: "26400", personal_bests: 9 },
  totals_before: { workouts: 6, sets: 120, volume_kg: "22100", personal_bests: 11 },
  lifts: [
    { slug: "barbell_squat", name: "Barbell Squat", before: figures(70, 8), now: figures(77.5, 6), result: "better" },
    { slug: "romanian_deadlift", name: "Romanian Deadlift", before: figures(65, 8), now: figures(72.5, 8), result: "better" },
    { slug: BENCH, name: "Bench Press", before: figures(45, 8), now: figures(50, 6), result: "better" },
    { slug: "face_pull", name: "Face Pull", before: figures(20, 15), now: figures(20, 15), result: "same" },
  ],
  went_up: 3,
  ready: true,
  since: "2026-09-01",
};

/** A view of Progress at `name`'s size, on the demo. */
async function progress(browser: Browser, name: string, search: string) {
  const page = await openDemo(browser, name);
  await page.goto(`/progress?${search}`);
  return page;
}

/** What only each view shows once the demo's history is in it. */
const VIEW_SHOWS: Record<string, (page: Page) => Promise<void>> = {
  async strength(page) {
    await expect(h2(page, /^(\d+% (stronger|down)|Level)$/)).toBeVisible();
    await expect(page.getByRole("img", { name: /^How much stronger, week by week\./ })).toBeVisible();
  },
  async wall(page) {
    await expect(h2(page, /^\d+ sets and [\d,.]+ tonnes$/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Day [A-C].*, \d+ sets/ }).first()).toBeVisible();
  },
  async plates(page) {
    await expect(page.getByRole("list", { name: /^Plates of / })).toBeVisible();
    await expect(section(page, "Also coming")).toBeVisible();
  },
  async compare(page) {
    await expect(h2(page, "3 of 4 lifts went up")).toBeVisible();
  },
  async time(page) {
    await expect(h2(page, /within 5 minutes of the plan$/)).toBeVisible();
    await expect(section(page, "Usual length")).toBeVisible();
  },
  async records(page) {
    await expect(section(page, "Hall of records")).toBeVisible();
    await expect(section(page, "Highlights")).toBeVisible();
  },
};

const views = (size: "desktop" | "phone"): Group => ({
  title: `Progress on the demo, ${size}: the six views`,
  screens: Object.keys(VIEW_SHOWS).map((view) => `progress-${view}-${size}`),
  async run(show, browser) {
    for (const [view, shows] of Object.entries(VIEW_SHOWS)) {
      const name = `progress-${view}-${size}`;
      await show(name, async () => {
        const page = await openDemo(browser, name);
        if (view === "compare") {
          await page.route("**/api/v1/progress/compare*", (r) => r.fulfill({ json: COMPARISON }));
        }
        await page.goto(`/progress?view=${view}`);
        await shows(page);
        return page;
      });
    }
  },
});

const liftsAndMonth: Group = {
  title: "Progress on the demo: a lift, the month page, a past workout, no connection",
  screens: [
    "progress-strength-lift-desktop",
    "progress-strength-lift-phone",
    "progress-wall-lift-desktop",
    "month-desktop",
    "month-phone",
    "past-workout-phone",
    "no-connection-phone",
  ],
  async run(show, browser) {
    for (const name of ["progress-strength-lift-desktop", "progress-strength-lift-phone"]) {
      await show(name, async () => {
        const page = await progress(browser, name, "view=strength&lift=barbell_squat");
        await expect(h2(page, /^Barbell Squat, /)).toBeVisible();
        await expect(page.getByRole("img", { name: /^Barbell Squat: Estimated max\./ })).toBeVisible();
        return page;
      });
    }
    await show("progress-wall-lift-desktop", async () => {
      const name = "progress-wall-lift-desktop";
      const page = await progress(browser, name, "view=wall&lift=barbell_squat");
      await expect(h2(page, /^\d+ sets of Barbell Squat$/)).toBeVisible();
      return page;
    });

    // Last month, which the demo's twelve weeks always cover: by UTC, the demo's own time zone.
    const last = new Date();
    last.setUTCDate(0);
    const month = last.toISOString().slice(0, 7);
    for (const name of ["month-desktop", "month-phone"]) {
      await show(name, async () => {
        const page = await openDemo(browser, name);
        await page.goto(`/progress/months/${month}`);
        await expect(h1(page, new RegExp(`^${last.toLocaleDateString("en", { month: "long", timeZone: "UTC" })}`))).toBeVisible();
        await expect(section(page, "The wall")).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }

    await show("past-workout-phone", async () => {
      const page = await progress(browser, "past-workout-phone", "view=wall");
      // As in the picture: a Day B, its second set.
      await page.getByRole("button", { name: /^Day B.*, \d+ sets/ }).last().click();
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByRole("button", { name: "Delete this workout" })).toBeVisible();
      await sheet
        .getByRole("listitem")
        .getByRole("button", { name: /^2\s*[\d.]+ × \d+/ })
        .filter({ hasNotText: /warm/i })
        .first()
        .click();
      // The editor opens under the row, below the fold here, and is brought into view whole.
      for (const button of ["Save", "Remove set"]) {
        await expect(sheet.getByRole("button", { name: button })).toBeInViewport({ ratio: 1 });
      }
      return page;
    });

    await show("no-connection-phone", async () => {
      const page = await openDemo(browser, "no-connection-phone");
      await page.route("**/api/v1/progress/**", (r) => r.abort());
      await page.goto("/progress");
      // The app asks three more times, 7 s in all, before it says so.
      await expect(page.getByRole("heading", { name: "Could not reach GymTracker" })).toBeVisible({
        timeout: 20_000,
      });
      return page;
    });
  },
};

// ---- The first weeks: an account with one, three and eight workouts ----------------------------

/** The pictures' first week: each day its own lifts, with their first weights and reps. */
const FIRST_WEEKS: [string, [string, number, number][]][] = [
  [
    "Day A",
    [
      ["barbell_squat", 75, 6],
      [BENCH, 45, 6],
      ["bent_over_barbell_row", 40, 6],
      ["seated_cable_rows", 35, 12],
      ["triceps_pushdown", 17.5, 12],
      ["one-arm_dumbbell_row", 18, 10],
    ],
  ],
  [
    "Day B",
    [
      ["romanian_deadlift", 62.5, 6],
      ["dumbbell_shoulder_press", 12, 12],
      ["face_pull", 12.5, 12],
      ["side_lateral_raise", 6, 12],
    ],
  ],
  [
    "Day C",
    [
      ["leg_press", 100, 12],
      ["wide-grip_lat_pulldown", 40, 6],
    ],
  ],
];

/** A time zone where it is at least nine in the morning now, and not yet midnight. */
const wellIntoTheDay = () => (new Date().getUTCHours() < 12 ? "Asia/Tokyo" : "UTC");

/**
 * A new account that has done the week's days in turn, `count` times, the last one today: two hours
 * ago is today, and so in this month, only where the day is that old.
 */
async function afterWorkouts(browser: Browser, count: number) {
  const page = await open(browser, "today-phone", undefined, undefined, wellIntoTheDay());
  await signUp(page, `screens-first-${count}`);
  await syncDone(
    page,
    Array.from({ length: count }, (_, n) => {
      const [day, lifts] = FIRST_WEEKS[n % 3]!;
      const items = lifts.map(([exercise, kg, reps]) => ({
        exercise,
        sets: 3,
        reps: [reps, reps] as [number, number],
        kg: String(kg + 2.5 * Math.floor(n / 3)),
        rest: 90,
      }));
      // Two days apart; the newest two hours ago.
      return { ago: (count - 1 - n) * 2 + 0.1, plan: planOf(day, items).workouts[0]! };
    }),
  );
  return page;
}

type FirstScreen = [name: string, search: string, shows: (page: Page) => Promise<void>];

/** A view that both sizes show, saying the same. */
const atBothSizes = (count: number, view: string, shows: FirstScreen[2]): FirstScreen[] =>
  ["desktop", "phone"].map((size) => [
    `first-weeks-${count}-${view}-${size}`,
    `view=${view}`,
    shows,
  ]);

const early = (title: string) => async (page: Page) => {
  await expect(h2(page, title)).toBeVisible();
};

const FIRST: Record<1 | 3 | 8, FirstScreen[]> = {
  1: [
    ...atBothSizes(1, "strength", early("These are your numbers to beat")),
    ...atBothSizes(1, "wall", async (page) => {
      await expect(page.getByText("Your wall starts here.")).toBeVisible();
    }),
    ...atBothSizes(1, "plates", async (page) => {
      await expect(page.getByRole("list", { name: /^Plates of / })).toBeVisible();
      await expect(section(page, /^Your collection, 1 plate$/)).toBeVisible();
    }),
    ["first-weeks-1-compare-phone", "view=compare", early("Compare opens with your second month")],
    ["first-weeks-1-time-phone", "view=time", early("Time opens after three workouts")],
    ["first-weeks-1-records-phone", "view=records", early("Your first record is close")],
  ],
  3: [
    ...atBothSizes(3, "strength", async (page) => {
      await early("These are your numbers to beat")(page);
      await expect(page.getByRole("main")).toContainText("Leg Press"); // of Day C, the third
    }),
    ...atBothSizes(3, "wall", async (page) => {
      await expect(h2(page, /^\d+ sets and /)).toBeVisible();
      await expect(page.getByText("Each block is a set.")).toBeVisible();
      await expect(section(page, "Tonnes each week")).toHaveCount(0);
    }),
    ...atBothSizes(3, "plates", async (page) => {
      await expect(section(page, /^Your collection, \d+ plates$/)).toBeVisible();
      await expect(section(page, "Plates won by month")).toHaveCount(0);
    }),
  ],
  8: [
    ...atBothSizes(8, "strength", early("Since your first workout")),
    ...atBothSizes(8, "wall", async (page) => {
      await expect(section(page, "Tonnes each week")).toBeVisible();
    }),
    ...atBothSizes(8, "plates", async (page) => {
      await expect(section(page, "Plates won by month")).toBeVisible();
    }),
  ],
};

const firstWeeks = ([1, 3, 8] as const).map(
  (count): Group => ({
    title: `Progress after ${count === 1 ? "the first workout" : `${count} workouts`}`,
    screens: FIRST[count].map(([name]) => name),
    async run(show, browser) {
      const owner = await afterWorkouts(browser, count);
      for (const [name, search, shows] of FIRST[count]) {
        await show(name, async () => {
          const page = await open(browser, name, owner.context());
          await page.goto(`/progress?${search}`);
          await shows(page);
          return page;
        });
      }
    },
  }),
);

// ---- The workout ------------------------------------------------------------------------------

/**
 * An account that follows an invented day and has done it once as planned, a week ago, with
 * pain 5 after the first press set: so there is a "last time", a next plate and a held weight.
 */
async function doneOnce(browser: Browser, name: string, plan: ReturnType<typeof planOf>) {
  const page = await open(browser, name);
  await signUp(page, "screens-workout");
  await consentToPain(page);
  await syncDone(page, [{ ago: 7, plan: plan.workouts[0]!, pain: { dumbbell_shoulder_press: 5 } }]);
  await followPlan(page, plan);
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("img", { name: /^Romanian Deadlift, .* to go$/ })).toBeVisible();
  return page;
}

/** The page at the picture's size, for a screen reached by what was done on it. */
async function sized(page: Page, name: string) {
  await atSize(page, name);
  return page;
}

const liftToAllSets: Group = {
  title: "the workout: Lift, Rest and All sets",
  screens: [
    "lift-phone",
    "lift-small-phone",
    "rest-phone",
    "rest-pain-phone",
    "rest-won-phone",
    "allsets-phone",
    "allsets-end-phone",
  ],
  async run(show, browser) {
    const page = await doneOnce(browser, "lift-phone", dayB);
    await show("lift-phone", () => sized(page, "lift-phone"));
    await show("lift-small-phone", () => sized(page, "lift-small-phone"));

    await show("rest-phone", async () => {
      await atSize(page, "rest-phone");
      await setDone(page).click();
      await expect(skipRest(page)).toBeVisible();
      return page;
    });
    const pain = page.getByRole("dialog", { name: "Pain" });
    await show("rest-pain-phone", async () => {
      await page.getByRole("button", { name: /^Pain/ }).click();
      await expect(pain).toBeVisible();
      return sized(page, "rest-pain-phone");
    });
    await pain.getByRole("button", { name: "Close" }).click();
    await skipRest(page).click();

    // 80 in the second set: the plate is won on Rest.
    await show("rest-won-phone", async () => {
      await typeWeight(page, "80");
      await setDone(page).click();
      await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
      return sized(page, "rest-won-phone");
    });
    await skipRest(page).click();

    // All sets with the second set open to fix, then its end.
    const sets = page.getByRole("dialog", { name: "All sets" });
    await show("allsets-phone", async () => {
      await page.getByRole("button", { name: "All sets" }).click();
      await sets.getByRole("button", { name: /^2\s*80 × 8/ }).click();
      await expect(sets.getByText("Editing")).toBeVisible();
      return sized(page, "allsets-phone");
    });
    await sets.getByRole("button", { name: "Close" }).click();
    await expect(sets).toHaveCount(0);
    await show("allsets-end-phone", async () => {
      await page.getByRole("button", { name: "All sets" }).click();
      await expect(sets.getByRole("button", { name: "Finish workout now" })).toBeVisible();
      await atSize(page, "allsets-end-phone");
      await scrollToEnd(page, "[role=dialog]");
      await expect(sets.getByRole("button", { name: "Finish workout now" })).toBeInViewport({ ratio: 1 });
      return page;
    });
  },
};

const adjusting: Group = {
  title: "Adjust today, on the demo",
  screens: ["today-adjust-phone", "adjust-today-phone", "adjust-today-desktop"],
  async run(show, browser) {
    await show("today-adjust-phone", async () => {
      const page = await openDemo(browser, "today-adjust-phone");
      await showToday(page, "today");
      await expect(page.getByRole("button", { name: "Adjust", exact: true })).toBeVisible();
      return page;
    });
    for (const name of ["adjust-today-phone", "adjust-today-desktop"]) {
      await show(name, async () => {
        const page = await openDemo(browser, name);
        await showToday(page, "today");
        await page.getByRole("button", { name: "Adjust", exact: true }).click();
        const sheet = page.getByRole("dialog", { name: "Adjust today" });
        await sheet.getByRole("button", { name: "Legs" }).click();
        await expect(sheet.getByText(/^About \d+ min, was \d+\. Your plan stays the same\.$/)).toBeVisible();
        // Nothing lies over it, such as the tab bar.
        await sheet.getByRole("button", { name: "Start workout" }).click({ trial: true });
        await photosDrawn(page);
        return page;
      });
    }
  },
};

const setsSkipSwap: Group = {
  title: "the workout: sets, Skip, Swap and Adjust today",
  screens: [
    "lift-sets-phone",
    "lift-sets-small-phone",
    "swap-search-phone",
    "swap-search-results-phone",
    "swap-check-phone",
    "lift-one-side-phone",
    "lift-one-side-small-phone",
    "rest-one-more-phone",
    "lift-skipped-phone",
    "lift-sets-superset-phone",
    "adjust-during-phone",
  ],
  async run(show, browser) {
    const page = await doneOnce(browser, "lift-phone", dayB);
    const sets = page.getByRole("dialog", { name: "All sets" });
    const openAllSets = () => page.getByRole("button", { name: "All sets" }).click();
    for (const name of ["lift-sets-phone", "lift-sets-small-phone"]) {
      await show(name, async () => {
        await expect(page.getByRole("button", { name: "One set more" })).toBeVisible();
        return sized(page, name);
      });
    }

    const swap = page.getByRole("dialog", { name: "Swap" });
    await show("swap-search-phone", async () => {
      await openAllSets();
      await sets.getByRole("button", { name: "Swap exercise" }).click();
      await expect(swap.getByRole("region", { name: "Suggested" }).getByText("Leg Press")).toBeVisible();
      return sized(page, "swap-search-phone");
    });
    await show("swap-search-results-phone", async () => {
      await swap.getByRole("searchbox").fill("row");
      await expect(swap.getByRole("region", { name: "Exercises" }).getByRole("button").first()).toBeVisible();
      return sized(page, "swap-search-results-phone");
    });
    await show("swap-check-phone", async () => {
      await swap.getByRole("button", { name: /^One-Arm Dumbbell Row/ }).click();
      await expect(swap.getByRole("switch", { name: "Each side" })).toBeChecked();
      return sized(page, "swap-check-phone");
    });
    await swap.getByRole("textbox", { name: "Weight" }).fill("20");
    await swap.getByRole("button", { name: "Swap", exact: true }).click();
    await setDone(page).click();
    for (const name of ["lift-one-side-phone", "lift-one-side-small-phone"]) {
      await show(name, async () => {
        await expect(liftHeading(page)).toHaveText("One-Arm Dumbbell Row");
        await expect(page.locator(".lift__side")).toHaveText("Left side");
        return sized(page, name);
      });
    }

    await show("rest-one-more-phone", async () => {
      for (;;) {
        await setDone(page).click();
        await expect(skipRest(page).or(setDone(page))).toBeVisible();
        if (await page.getByRole("button", { name: "One more set" }).isVisible()) break;
        if (await skipRest(page).isVisible()) await skipRest(page).click();
      }
      return sized(page, "rest-one-more-phone");
    });
    await skipRest(page).click();
    await show("lift-skipped-phone", async () => {
      await openAllSets();
      await sets.getByRole("button", { name: "Skip exercise" }).click();
      await expect(page.getByText("Skipped Face Pull")).toBeVisible();
      return sized(page, "lift-skipped-phone");
    });
    await show("lift-sets-superset-phone", async () => {
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(liftHeading(page)).toHaveText("Face Pull");
      return sized(page, "lift-sets-superset-phone");
    });
    await show("adjust-during-phone", async () => {
      await setDone(page).click();
      await openAllSets();
      await sets.getByRole("button", { name: "Adjust today" }).click();
      const sheet = page.getByRole("dialog", { name: "Adjust today" });
      await sheet.getByRole("button", { name: "Shoulders" }).click();
      await expect(sheet.getByText("3 of 3 sets done")).toBeVisible();
      return sized(page, "adjust-during-phone");
    });
  },
};

const supersetToFinish: Group = {
  title: "the workout: a superset, a held weight, a hold and Finish",
  screens: [
    "lift-superset-phone",
    "lift-held-phone",
    "lift-timed-phone",
    "finish-phone",
    "finish-end-phone",
  ],
  async run(show, browser) {
    const page = await doneOnce(browser, "lift-phone", dayB);
    await workToFinish(page, {
      beforeSet: async (name, line) => {
        if (name === "Romanian Deadlift" && line === "Set 2 of 3") await typeWeight(page, "80");
        // The superset's partner while the sync cannot reach the server: "Not synced yet".
        if (name === "Face Pull" && line.startsWith("Set 1 of 2")) {
          await page.route("**/api/v1/sync", (route) => route.abort());
        }
        if (name === "Side Lateral Raise" && line.startsWith("Set 1 of 2")) {
          await show("lift-superset-phone", async () => {
            await expect(page.getByText("Not synced yet")).toBeVisible();
            await expect(page.locator(".lift__partner")).toHaveText("With Face Pull");
            return sized(page, "lift-superset-phone");
          });
          await page.unroute("**/api/v1/sync");
        }
        // The press held after the pain; a set added, so Finish asks to save the change.
        if (name === "Dumbbell Shoulder Press" && line === "Set 1 of 2") {
          await show("lift-held-phone", async () => {
            await expect(page.getByText(/you noted pain then/)).toBeVisible();
            return sized(page, "lift-held-phone");
          });
          await page.getByRole("button", { name: "One set more" }).click();
        }
        if (name === "Plank" && line.startsWith("Left side")) {
          await show("lift-timed-phone", async () => {
            await expect(page.locator(".lift__side")).toHaveText("Left side");
            await expect(page.locator(".stepper__unit").filter({ hasText: "seconds" })).toBeVisible();
            return sized(page, "lift-timed-phone");
          });
        }
      },
    });
    await show("finish-phone", async () => {
      await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
      return sized(page, "finish-phone");
    });
    await show("finish-end-phone", async () => {
      await atSize(page, "finish-end-phone");
      await scrollToEnd(page, "main");
      // Done stays in view all the way down; what stands at the end does not.
      await expect(page.getByRole("button", { name: "Save to plan" })).toBeInViewport({ ratio: 1 });
      return page;
    });
  },
};

const noPlate: Group = {
  title: "the workout: Finish without a plate",
  screens: ["finish-no-plate-phone"],
  async run(show, browser) {
    const page = await doneOnce(browser, "lift-phone", dayB);
    await show("finish-no-plate-phone", async () => {
      await typeWeight(page, "60");
      await setDone(page).click();
      await skipRest(page).click();
      await page.getByRole("button", { name: "All sets" }).click();
      await page.getByRole("button", { name: "Finish workout now" }).click();
      await page.getByRole("button", { name: "Finish", exact: true }).click();
      await expect(finished(page)).toBeVisible();
      await expect(page.getByRole("img", { name: /plate, won$/ })).toHaveCount(0);
      return sized(page, "finish-no-plate-phone");
    });
  },
};

const desktopWorkout: Group = {
  title: "the workout on a computer",
  screens: ["lift-desktop", "rest-desktop", "allsets-desktop", "finish-desktop"],
  async run(show, browser) {
    const page = await doneOnce(browser, "lift-desktop", dayBDesktop);
    await show("lift-desktop", async () => page);
    await show("rest-desktop", async () => {
      await setDone(page).click();
      await expect(skipRest(page)).toBeVisible();
      return page;
    });
    await skipRest(page).click();
    await typeWeight(page, "80");
    await setDone(page).click();
    await skipRest(page).click();

    const sets = page.getByRole("dialog", { name: "All sets" });
    await show("allsets-desktop", async () => {
      await page.getByRole("button", { name: "All sets" }).click();
      await sets.getByRole("button", { name: /^2\s*80 × 8/ }).click();
      await expect(sets.getByText("Editing")).toBeVisible();
      return page;
    });
    await sets.getByRole("button", { name: "Close" }).click();
    await expect(sets).toHaveCount(0);
    await show("finish-desktop", async () => {
      await workToFinish(page);
      await expect(page.getByRole("img", { name: /80 kg plate, won$/ })).toBeVisible();
      return page;
    });
  },
};

// ---- Stage 2: connecting an agent -----------------------------------------------------------

/** The account of the pictures, who keeps pain scores. Changed in the browser only. */
async function picturedAccount(page: Page) {
  await page.route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: response.ok() ? { ...me, email: "name@example.com", health_consent: true } : me,
    });
  });
}

const connecting: Group = {
  title: "connecting an agent",
  screens: [
    "connect-desktop",
    "connect-phone",
    "connect-warning-desktop",
    "connect-warning-phone",
    "connect-failed-desktop",
    "connect-failed-phone",
    "connect-other-browser-desktop",
    "connect-other-browser-phone",
  ],
  async run(show, browser) {
    const page = await open(browser, "connect-phone");
    await setUp(page);
    await expect(page).toHaveURL(/\/$/);
    await picturedAccount(page);
    const agent = await startAgent("Training helper");
    // Both warnings are the truth about the stand-in agent.
    await page.goto(agent.address);
    await show("connect-warning-phone", async () => {
      await expect(page.getByRole("heading", { name: 'Connect "Training helper"?' })).toBeVisible();
      return sized(page, "connect-warning-phone");
    });
    await show("connect-warning-desktop", () => sized(page, "connect-warning-desktop"));
    // An agent its own site vouches for needs a public site: here only the answer says so.
    await page.route("**/api/v1/oauth/requests/*", async (route) => {
      const response = await route.fetch();
      const asked = (await response.json()) as Record<string, unknown>;
      const claude = { client_name: "Claude", client_host: "claude.ai", redirect_host: "claude.ai", local_only: false };
      await route.fulfill({ response, json: { ...asked, ...claude } });
    });
    await page.reload();
    for (const name of ["connect-desktop", "connect-phone"]) {
      await show(name, async () => {
        await expect(page.getByText("Verified address: claude.ai")).toBeVisible();
        return sized(page, name);
      });
    }
    agent.close();
    await page.goto(`/connect?request=${randomUUID()}`);
    for (const name of ["connect-failed-desktop", "connect-failed-phone"]) {
      await show(name, async () => {
        await expect(page.getByRole("heading", { name: "Couldn't connect" })).toBeVisible();
        return sized(page, name);
      });
    }

    // The link of a person who was connecting, opened where no request waits.
    const email = `screens-connect-${Date.now()}@example.test`;
    const there = await open(browser, "connect-other-browser-phone");
    await there.request.post("/api/v1/auth/email/start", { data: { email, connecting_agent: true } });
    const link = new URL(await readSignInLink(there, email));
    await there.goto(link.pathname + link.search + link.hash);
    for (const name of ["connect-other-browser-phone", "connect-other-browser-desktop"]) {
      await show(name, async () => {
        await expect(
          there.getByRole("heading", { name: "Go back to the first browser" }),
        ).toBeVisible();
        return sized(there, name);
      });
    }
  },
};

/** The day of the pictures, a Wednesday afternoon. */
const PICTURED = "2026-12-16T14:20:00Z";
const CLAUDE = "c1a0de00-0000-4000-8000-000000000001";

/** One line of what an agent did, as the server says it. */
const did = (at: string, tools: string[], more: object = {}) => ({
  id: randomUUID(),
  at,
  connection_id: CLAUDE,
  agent: "Claude",
  tools,
  calls: 1,
  error_code: null,
  made_something: false,
  change: null,
  workout: null,
  ...more,
});
type Changed = { key: string; exercises: [slug: string, name: string, folder: string][]; values?: object };
const changedOn = (at: string, weekday: number, lines: Changed[]) =>
  did(at, ["change_plan"], {
    made_something: true,
    change: {
      revision_id: randomUUID(),
      plan_id: randomUUID(),
      kind: "changed",
      workouts: [{ name: "Day", weekday }],
      whole_plan: false,
      lines: lines.map(({ key, exercises, values = {} }) => ({
        key,
        workout: "Day",
        exercises: exercises.map(([slug]) => slug),
        values,
      })),
      exercises: lines.flatMap(({ exercises }) =>
        exercises.map(([slug, name, folder]) => ({
          slug,
          name,
          images: [`${folder}/0.jpg`, `${folder}/1.jpg`],
        })),
      ),
    },
  });

const ACTIVITY = [
  changedOn("2026-12-16T14:10:00Z", 4, [
    {
      key: "exercise_swapped",
      exercises: [
        ["leg_press", "Leg press", "Leg_Press"],
        ["barbell_squat", "Squats", "Barbell_Squat"],
      ],
    },
    {
      key: "rest",
      exercises: [["wide-grip_lat_pulldown", "Lat pulldown", "Wide-Grip_Lat_Pulldown"]],
      values: { from: 120, to: 90 },
    },
    { key: "sets", exercises: [["plank", "Plank", "Plank"]], values: { from: 2, to: 1 } },
  ]),
  did("2026-12-16T14:08:00Z", ["get_plan", "get_workout_history"], { calls: 3 }),
  changedOn("2026-12-15T19:32:00Z", 0, [
    {
      key: "group_made",
      exercises: [
        ["triceps_pushdown", "Triceps pushdown", "Triceps_Pushdown"],
        ["one-arm_dumbbell_row", "Dumbbell row", "One-Arm_Dumbbell_Row"],
      ],
      values: { kind: "superset" },
    },
  ]),
  changedOn("2026-12-13T10:05:00Z", 2, [
    {
      key: "rest",
      exercises: [["rowing_stationary", "Rowing", "Rowing_Stationary"]],
      values: { from: 90, to: 60 },
    },
  ]),
  did("2026-12-11T20:14:00Z", ["log_workout"], {
    made_something: true,
    workout: {
      id: randomUUID(),
      date: "2026-12-11",
      name: "Day C",
      blocks: [false, false, false, false, false, false, true, false],
    },
  }),
  did("2026-12-09T18:40:00Z", ["get_exercise_progress"]),
  did("2026-12-09T09:12:00Z", ["get_exercise_progress"], { agent: "Training helper" }),
];
const CONNECTED = [
  {
    id: CLAUDE,
    name: "Claude",
    host: "claude.ai",
    scopes: ["history:read", "plans:write", "workouts:write"],
    connected_at: "2026-11-28T10:00:00Z",
    last_used_at: "2026-12-16T14:10:00Z",
    signed_in: true,
  },
  {
    id: "c1a0de00-0000-4000-8000-000000000002",
    name: "Training helper",
    host: null,
    scopes: ["history:read"],
    connected_at: "2026-12-01T10:00:00Z",
    last_used_at: "2026-12-09T09:12:00Z",
    signed_in: true,
  },
];

/** What the server says about agents. An agent its own site vouches for needs a public site. */
async function picturedAgents(page: Page, connections: object[], lines: object[]) {
  const address = "https://gym.example.com/mcp";
  await page.route("**/api/v1/agents/connections", (route) =>
    route.fulfill({ json: { address, connections } }),
  );
  await page.route("**/api/v1/agents/activity?*", (route) => {
    const one = new URL(route.request().url()).searchParams.has("connection_id");
    const shown = one ? ACTIVITY.slice(0, 6) : ACTIVITY;
    return route.fulfill({ json: { lines: lines.length ? shown : [], more: lines.length ? "older" : null } });
  });
}

const agents: Group = {
  title: "the Agents pages",
  screens: [
    "agents-desktop",
    "agents-phone",
    "agents-empty-desktop",
    "agents-empty-phone",
    "agent-desktop",
    "agent-phone",
    "agent-permissions-phone",
    "agent-disconnect-desktop",
    "agent-disconnect-phone",
    "settings-agents-phone",
  ],
  async run(show, browser) {
    const page = await open(browser, "agents-phone", undefined, undefined, "UTC");
    await setUp(page);
    await expect(page).toHaveURL(/\/$/);
    await picturedAccount(page);
    await page.clock.setFixedTime(PICTURED);

    await picturedAgents(page, [], []);
    await page.goto("/agents");
    for (const name of ["agents-empty-phone", "agents-empty-desktop"]) {
      await show(name, async () => {
        await sized(page, name);
        await expect(h2(page, "Any other agent")).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    await picturedAgents(page, CONNECTED, ACTIVITY);
    await page.reload();
    for (const name of ["agents-phone", "agents-desktop"]) {
      await show(name, async () => {
        await sized(page, name);
        await expect(page.getByText("Claude changed Friday")).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    await page.goto(`/agents/${CLAUDE}`);
    for (const name of ["agent-desktop", "agent-phone"]) {
      await show(name, async () => {
        await sized(page, name);
        await expect(page.getByText("Changed Friday")).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    for (const name of ["agent-disconnect-desktop", "agent-disconnect-phone"]) {
      await show(name, async () => {
        await sized(page, name);
        await page.getByRole("button", { name: "Disconnect" }).click();
        await expect(page.getByRole("alertdialog", { name: "Disconnect Claude?" })).toBeVisible();
        return page;
      });
      await page.getByRole("button", { name: "Cancel" }).click();
    }
    await show("agent-permissions-phone", async () => {
      await sized(page, "agent-permissions-phone");
      await page.getByRole("button", { name: "Change permissions" }).click();
      const sheet = page.getByRole("dialog", { name: "What Claude may do" });
      await sheet.getByRole("switch", { name: "Log workouts" }).click();
      return page;
    });
    await show("settings-agents-phone", async () => {
      await page.goto("/settings");
      await expect(page.getByText("2 connected")).toBeVisible();
      return sized(page, "settings-agents-phone");
    });
  },
};

/** A state of the server's About you, as the pictures draw it: invented answers. */
function picturedAbout({ fresh = false, empty = false, limits = "written" as "off" | "empty" | "written" } = {}) {
  const answer = (topic: string, text: string, by: string, at: string, more: object = {}) => ({
    topic,
    text,
    version: randomUUID(),
    written_by: by === "You" ? "you" : "agent",
    agent: by === "You" ? null : by,
    written_at: at,
    // "New" in the pictures: what Claude wrote today.
    seen: !(fresh && at.startsWith("2026-12-16")),
    before: null,
    ...more,
  });
  const today = "2026-12-16T09:00:00Z";
  const answers = [
    answer("goal", "Get stronger, and do ten pull-ups by summer.", "Claude", today, {
      before: { text: "Get stronger.", written_by: "you", agent: null, written_at: "2026-12-09T10:00:00Z" },
    }),
    answer("experience", "Two years in the gym, on and off. Squats about 90 kg for 6.", "Claude", today),
    answer("days", "Three days a week, 45 minutes at most.", "You", "2026-12-09T10:00:00Z"),
    answer("place", "A full gym. The leg press is always taken on Friday evenings.", "Claude", today),
    answer("likes", "Likes rowing. No burpees.", "Claude", "2026-11-28T10:00:00Z"),
    answer("limits", "The right wrist gets sore in long planks.", "Claude", today),
  ];
  return {
    limits_consent: limits !== "off",
    answers: empty ? [] : answers.filter(({ topic }) => topic !== "limits" || limits === "written"),
  };
}

const PAIRS = [
  "about",
  "about-empty",
  "about-change",
  "about-limits-empty",
  "about-new",
  "about-save-failed",
  "about-clash",
  "about-no-connection",
  "settings-about",
  "settings-about-updated",
  "agents-about-updated",
  "agents-empty-coach",
];

const aboutYou: Group = {
  title: "About you",
  screens: [
    ...PAIRS.flatMap((name) => [`${name}-phone`, `${name}-desktop`]),
    "agents-about-phone",
    "agents-about-desktop",
    "about-limits-off-phone",
  ],
  async run(show, browser) {
    test.setTimeout(150_000); // many states, and without a connection each waits out its retries
    const page = await open(browser, "about-phone", undefined, undefined, "UTC");
    await setUp(page);
    await expect(page).toHaveURL(/\/$/);
    await picturedAccount(page);
    await page.clock.setFixedTime(PICTURED);
    await picturedAgents(page, CONNECTED, ACTIVITY);

    let about = picturedAbout();
    let reach = true;
    let reply: "saved" | "lost" | "clash" = "saved";
    await page.route("**/api/v1/me/about", (route) => {
      if (route.request().method() === "GET") {
        return reach ? route.fulfill({ json: about }) : route.abort();
      }
      if (reply === "lost") return route.abort();
      const now = picturedAbout().answers[0]!;
      return route.fulfill({
        status: 409,
        json: { error: { code: "about_changed", detail: { current: now } } },
      });
    });
    await page.route("**/api/v1/me/about/seen", (route) => route.fulfill({ status: 204 }));

    /** Every size of one state: `bring` opens it anew, so that nothing is left from the last. */
    const pair = async (name: string, bring: () => Promise<unknown>, sizes = ["phone", "desktop"]) => {
      for (const size of sizes) {
        await show(`${name}-${size}`, async () => {
          await atSize(page, `${name}-${size}`);
          await bring();
          return page;
        });
      }
    };
    const answer = (topic: RegExp) => page.getByRole("button", { name: topic });
    const goal = async () => {
      await page.goto("/settings/about");
      const wide = page.viewportSize()!.width >= 900;
      await answer(wide ? /^Change: Goal$/ : /^Goal/).click();
      return page.getByRole("dialog");
    };
    const at = async (state: typeof about, address = "/settings/about", text = "Pain and limits") => {
      about = state;
      await page.goto(address);
      await expect(page.getByText(text).first()).toBeVisible();
    };

    await pair("about", () => at(picturedAbout()));
    await pair("about-empty", () => at(picturedAbout({ empty: true, limits: "off" })));
    await pair("about-limits-empty", () => at(picturedAbout({ limits: "empty" })));
    await pair("about-new", () => at(picturedAbout({ fresh: true })));
    about = picturedAbout();
    await pair("about-change", async () => expect(await goal()).toBeVisible());
    await pair(
      "about-limits-off",
      async () => {
        await at(picturedAbout());
        await page.getByRole("switch", { name: "Keep pain and limits" }).click();
        await expect(page.getByRole("alertdialog", { name: "Delete pain and limits?" })).toBeVisible();
      },
      ["phone"],
    );
    about = picturedAbout();
    for (const [name, how, typed] of [
      ["about-save-failed", "lost", "Get stronger, and do twelve pull-ups by June."],
      ["about-clash", "clash", "Get stronger, and squat 100 kg."],
    ] as const) {
      reply = how;
      await pair(name, async () => {
        const sheet = await goal();
        await sheet.getByRole("textbox").fill(typed);
        await sheet.getByRole("button", { name: "Save" }).click();
        await expect(sheet.getByRole("alert")).toBeVisible();
      });
    }
    reach = false;
    await pair("about-no-connection", async () => {
      await page.goto("/settings/about");
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 20_000 });
    });
    reach = true;

    await pair("settings-about", () => at(picturedAbout(), "/settings", "About you"));
    await pair("settings-about-updated", () =>
      at(picturedAbout({ fresh: true }), "/settings", "Updated by Claude"),
    );
    await pair("agents-about", () => at(picturedAbout(), "/agents", "See what they know"));
    await picturedAgents(page, CONNECTED, ACTIVITY);
    const updated = [did("2026-12-16T14:12:00Z", ["update_about_you"]), ...ACTIVITY];
    await page.route("**/api/v1/agents/activity?*", (route) =>
      route.fulfill({ json: { lines: updated, more: "older" } }),
    );
    await pair("agents-about-updated", () =>
      at(picturedAbout({ fresh: true }), "/agents", "Claude sent answers for About you"),
    );
    await picturedAgents(page, [], []);
    await pair("agents-empty-coach", async () => {
      await page.goto("/agents");
      await expect(page.getByText("“Create a program for me.”")).toBeVisible();
      await photosDrawn(page);
    });
  },
};

/** The account of `withClaude` in windows of its own, as the pictures have it. */
async function seenBy(browser: Browser, name: string, owner: Page) {
  const page = await open(browser, name, owner.context());
  await followedForWeeks(page);
  await todayAs(page, "today");
  await picturedTimes(page);
  return page;
}

const oneChange: Group = {
  title: "one change by an agent, on Today, in the week and undone",
  screens: [
    "today-agent-change-desktop",
    "today-agent-change-phone",
    "week-agent-change-desktop",
    "change-review-desktop",
    "change-review-phone",
    "change-undone-desktop",
    "change-undone-phone",
  ],
  async run(show, browser) {
    const claude = await withClaude(browser, "change-review-phone");
    await claude.friday();
    const line = (page: Page) => page.getByRole("button", { name: "Claude changed Friday. Review" });
    for (const name of ["today-agent-change-desktop", "today-agent-change-phone"]) {
      await show(name, async () => {
        const page = await seenBy(browser, name, claude.page);
        await page.goto("/");
        await expect(line(page)).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    const undone = ["change-undone-desktop", "change-undone-phone"];
    for (const [i, name] of ["change-review-desktop", "change-review-phone"].entries()) {
      const wide = i === 0;
      const page = await seenBy(browser, name, claude.page);
      await page.goto(wide ? `/plan/${claude.planId}` : "/");
      await expect(line(page)).toBeVisible();
      await photosDrawn(page);
      if (wide) await show("week-agent-change-desktop", () => sized(page, "week-agent-change-desktop"));
      await sized(page, name);
      await line(page).click();
      await expect(page.getByRole("heading", { name: "Claude changed Friday" })).toBeVisible();
      await photosDrawn(page);
      await show(name, () => Promise.resolve(page));
      await sized(page, undone[i]!);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      const putBack = page.getByRole("button", { name: "Put it back" });
      await expect(page.getByText("Undone. Friday is as it was.")).toBeVisible();
      await putBack.hover(); // the note stays while it is pointed at
      await show(undone[i]!, () => Promise.resolve(page));
      await claude.friday(); // done again, for the next window
    }
    claude.close();
  },
};

const severalChanges: Group = {
  title: "several changes by an agent, the plan's history and a dictated workout",
  screens: [
    "change-review-several-desktop",
    "change-review-several-phone",
    "plan-history-agent-desktop",
    "plan-history-agent-phone",
    "past-workout-agent-desktop",
    "past-workout-agent-phone",
  ],
  async run(show, browser) {
    const claude = await withClaude(browser, "change-review-several-phone");
    await olderHistory(claude.page, claude.planId);
    await claude.rowing();
    await claude.superset();
    await claude.deadlift();
    await claude.friday();
    for (const name of ["change-review-several-desktop", "change-review-several-phone"]) {
      await show(name, async () => {
        const page = await seenBy(browser, name, claude.page);
        await page.goto(name.endsWith("phone") ? "/" : `/plan/${claude.planId}`);
        await page.getByRole("button", { name: "Claude made 3 changes. Review" }).click();
        await expect(page.getByRole("button", { name: "Keep all" })).toBeVisible();
        await photosDrawn(page);
        return page;
      });
    }
    for (const name of ["plan-history-agent-desktop", "plan-history-agent-phone"]) {
      await show(name, async () => {
        const page = await seenBy(browser, name, claude.page);
        await page.goto(`/plan/${claude.planId}/history`);
        await expect(page.getByText(/Barbell squat instead of leg press\./)).toBeVisible();
        await expect(page.getByText("You undid a change")).toBeVisible();
        return page;
      });
    }
    await claude.dictated();
    for (const name of ["past-workout-agent-desktop", "past-workout-agent-phone"]) {
      await show(name, async () => {
        const page = await seenBy(browser, name, claude.page);
        await page.goto("/progress?view=wall");
        await page.getByRole("button", { name: /^Day C.*, 8 sets/ }).last().click();
        await expect(page.getByRole("dialog").getByText("Logged by Claude")).toBeVisible();
        return page;
      });
    }
    claude.close();
  },
};

// ---- The list and the run ---------------------------------------------------------------------

const onTheirOwn = [
  signedOut,
  settingsAndExercises,
  plans,
  week,
  ...firstWeeks,
  liftToAllSets,
  setsSkipSwap,
  supersetToFinish,
  noPlate,
  desktopWorkout,
  connecting,
  agents,
  aboutYou,
  oneChange,
  severalChanges,
];
const onTheDemo = [today, adjusting, exercise, views("desktop"), views("phone"), liftsAndMonth];

test("every approved picture has a screen here, and every screen a picture", () => {
  const screens = [...onTheirOwn, ...onTheDemo].flatMap((group) => group.screens);
  expect([...screens].sort()).toEqual([...APPROVED].sort());
});

// Each test opens its own windows.
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) {
    const [page] = context.pages();
    if (page) await closeView(page);
    else await context.close();
  }
});

function define({ title, screens, run }: Group) {
  test(title, async ({ browser }) => {
    const shown: string[] = [];
    await run(async (name, bring) => {
      await test.step(name, async () => check(await bring(), name));
      shown.push(name);
    }, browser);
    // What the list says this test shows, it did show.
    expect(shown.sort()).toEqual([...screens].sort());
  });
}

onTheirOwn.forEach(define);

test.describe("on the demo", () => {
  test.describe.configure({ mode: "serial" });
  onTheDemo.forEach(define);
});

// ---- Long exercise names ----------------------------------------------------------------------

// Invented, each 40 letters or more; one is mostly a single word.
const LONG = [
  "Single Arm Half Kneeling Landmine Press With Pause",
  "Counterbalancedantirotationalisometric Cable Row",
  "Deficit Paused Snatch Grip Romanian Deadlift On Blocks",
  "Seated Incline Neutral Grip Dumbbell Curl And Press",
] as const;

/** Still, accessible, nothing sideways and no text over other text. */
async function fits(page: Page, name: string, within: string) {
  await check(page, name);
  expect(await overlappingText(page, within, { allowUnderStickyBar: true }), name).toEqual([]);
}

/** A new account with the four exercises and a plan of them: a lift, a superset and a lift. */
async function longNames(browser: Browser) {
  const page = await open(browser, "today-phone");
  await signUp(page, "screens-long");
  const slugs: string[] = [];
  for (const name of LONG) slugs.push(await createExercise(page, { name, equipment: "barbell" }));
  const [press, row, deadlift, curl] = slugs as [string, string, string, string];
  const plan = (kg: number) =>
    planOf("Day B", [
      { exercise: deadlift, sets: 2, reps: [8, 8], kg: String(70 + kg), rest: 90 },
      {
        superset: [
          { exercise: row, reps: [12, 12], kg: String(20 + kg) },
          { exercise: curl, reps: [12, 12], kg: String(8 + kg) },
        ],
        rounds: 1,
        rest: 60,
      },
      { exercise: press, sets: 1, reps: [8, 8], kg: String(30 + kg), rest: 60 },
    ]);
  return { page, plan, deadlift };
}

for (const size of ["phone", "desktop"] as const) {
  test(`long names: Today and the six views of Progress, ${size}`, async ({ browser }) => {
    const { page, plan, deadlift } = await longNames(browser);
    // Ten weeks of it, going up, so every view has something to say.
    await syncDone(
      page,
      Array.from({ length: 12 }, (_, n) => ({
        ago: (11 - n) * 6 + 0.1,
        plan: plan(2.5 * n).workouts[0]!,
        predicted_s: 3600,
      })),
    );
    const created = await apiPost<{ id: string }>(page, "/api/v1/plans/import", {
      document: plan(27.5),
    });
    await apiPost(page, `/api/v1/plans/${created.id}/activate`, {});

    await page.setViewportSize(pictureSize(`today-${size}`));
    await page.goto("/");
    await expect(page.locator("[aria-label='In this workout']")).toContainText(LONG[2]);
    await photosDrawn(page);
    await fits(page, `long-today-${size}`, "main");

    const searches = [
      ...Object.keys(VIEW_SHOWS).map((view) => `view=${view}`),
      ...["strength", "wall", "plates"].map((view) => `view=${view}&lift=${deadlift}`),
    ];
    for (const search of searches) {
      await test.step(`${search} ${size}`, async () => {
        await page.goto(`/progress?${search}`);
        await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first()).toBeVisible();
        const [view, lift] = search.replace("view=", "").split("&lift=");
        const name = `long-${view}${lift ? "-lift" : ""}-${size}`;
        await fits(page, name, "main");
      });
    }
  });
}

test("long names: Progress before the strength line starts", async ({ browser }) => {
  const { page, plan } = await longNames(browser);
  await syncDone(
    page,
    [9, 2].map((ago) => ({ ago, plan: plan(9 - ago).workouts[0]! })),
  );
  await page.setViewportSize(pictureSize("first-weeks-8-strength-phone"));
  await page.goto("/progress?view=strength");
  await expect(page.getByRole("heading", { name: "Since your first workout" })).toBeVisible();
  await fits(page, "long-first-now-phone", "main");
});

test("long names: Lift, Rest, All sets and Finish", async ({ browser }) => {
  const { page, plan } = await longNames(browser);
  // Done once a week ago: there is a plate ahead on Lift, and Finish has one to name.
  await syncDone(page, [{ ago: 7, plan: plan(0).workouts[0]! }]);
  await followPlan(page, plan(0));
  await page.setViewportSize(pictureSize("lift-phone"));
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(liftHeading(page)).toHaveText(LONG[2]);
  await expect(page.getByRole("img", { name: new RegExp(`^${LONG[2]}, .* to go$`) })).toBeVisible();
  await fits(page, "long-lift-phone", "body");
  await page.setViewportSize(pictureSize("lift-small-phone"));
  await fits(page, "long-lift-small-phone", "body");
  await page.setViewportSize(pictureSize("lift-phone"));

  await typeWeight(page, "80");
  await setDone(page).click();
  await expect(skipRest(page)).toBeVisible();
  // The computer first, then the phone again: each must hold the name under the won plate.
  await page.setViewportSize(pictureSize("rest-desktop"));
  await fits(page, "long-rest-desktop", "body");
  await page.setViewportSize(pictureSize("rest-phone"));
  await fits(page, "long-rest-phone", "body");
  await page.setViewportSize(pictureSize("lift-small-phone"));
  await fits(page, "long-rest-small-phone", "body");
  await page.setViewportSize(pictureSize("rest-phone"));
  await skipRest(page).click();

  await page.getByRole("button", { name: "All sets" }).click();
  const sets = page.getByRole("dialog", { name: "All sets" });
  await expect(sets.getByText(LONG[1])).toBeVisible();
  await fits(page, "long-allsets-phone", "[role=dialog]");
  await sets.getByRole("button", { name: "Close" }).click();
  await expect(sets).toHaveCount(0);

  await workToFinish(page);
  await expect(page.getByRole("img", { name: `${LONG[2]}, 80 kg plate, won` })).toBeVisible();
  await fits(page, "long-finish-phone", "main");
});
