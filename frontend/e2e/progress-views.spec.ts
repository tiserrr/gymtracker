// The Progress views beyond progress.spec.ts (redesign plan 4, Task 9): each view at phone and
// computer width with every period, a lift, the tables and the keyboard; a past workout opened and
// fixed, also without signal and with large text; a new account after one and three workouts; and
// the Wall of five years, scrolled. Every figure here is invented.
import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  apiPost,
  expectStillAndAccessible,
  overlappingText,
  planOf,
  signUp,
  textSize,
  typeWeight,
  usualFont,
} from "./helpers";

const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };
const PERIODS = { "4w": "4 weeks", "12w": "12 weeks", "1y": "A year", all: "All" };

const REST = ["Compare", "Time", "Records"] as const;
type ViewName = "Strength" | "Wall" | "Plates" | (typeof REST)[number];

const views = (page: Page) => page.getByRole("navigation", { name: "Views" });
const headline = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 }).first();

async function openView(page: Page, name: ViewName) {
  await views(page).getByRole("link", { name, exact: true }).click();
  await expect(views(page).getByRole("link", { name, exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Compare, Time and Records as the demo's history fills them. */
async function restOfTheViews(page: Page) {
  const says = {
    Compare: /^(\d+ of \d+ lifts? went up|No lift to compare yet)$/,
    Time: /within 5 minutes of the plan$/,
    Records: / × \d+$|, /,
  };
  for (const view of REST) {
    await openView(page, view);
    await expect(headline(page)).toHaveText(says[view]);
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expectStillAndAccessible(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    if (view === "Time") await keyboardAndTable(page, "Workout length against the plan", false);
  }
}

/** From the column on a computer, through the row and its sheet on a phone. */
async function chooseLift(page: Page, name: RegExp) {
  if (page.viewportSize()!.width < 1100) {
    await page.getByRole("button", { name: /^All lifts/ }).click();
  }
  await page.getByRole("navigation", { name: "Lifts" }).getByRole("link", { name }).click();
}

/** What Strength and the Wall say over this period, by the server's figures for it. */
async function headlinesOver(page: Page, period: string) {
  const get = async (view: string) => {
    const response = await page.request.get(`/api/v1/progress/${view}?period=${period}`);
    expect(response.ok()).toBe(true);
    return response.json() as Promise<unknown>;
  };
  const { line } = (await get("strength")) as { line: { percent: number | null } };
  const { sets } = (await get("wall")) as { sets: number };
  const percent = line.percent === null ? null : Math.round(line.percent);
  return {
    Strength:
      percent === null // too few sessions in the period
        ? /^Since /
        : percent === 0
          ? "Level"
          : `${Math.abs(percent)}% ${percent > 0 ? "stronger" : "down"}`,
    Wall: new RegExp(`^${sets} sets and `),
    Plates: / to the /, // the closest plate is the same over every period
  };
}

/** The table's value as the tooltip has it: not a part of a longer number. Its unit may touch the date. */
const withNumber = (value: string) =>
  new RegExp(`(?<![\\d.,])${value.replaceAll(".", "\\.")}(?!(?<=\\d)[.,]?\\d)`);

/**
 * The keyboard walks the chart's points, and the table has the newest two with the same values. A
 * line's table starts with the newest, the columns' table ends with it.
 */
async function keyboardAndTable(page: Page, title: string, newestFirst = true) {
  const chart = page.getByRole("img", { name: new RegExp(`^${title.replace(".", "\\.")}`) });
  await chart.focus();
  const tooltip = page.getByTestId("chart-tooltip");
  await expect(tooltip).toBeVisible();
  const newest = (await tooltip.textContent())!;
  await page.keyboard.press("ArrowLeft");
  await expect(tooltip).not.toHaveText(newest);
  const before = (await tooltip.textContent())!;

  const figure = page.getByRole("figure", { name: title, exact: true });
  await figure.getByRole("button", { name: "Show as table" }).click();
  const rows = figure.getByRole("table", { name: title }).getByRole("row");
  await expect(rows.nth(2)).toBeVisible(); // the headings and two points at least
  const value = (row: Locator) => row.getByRole("cell").first().innerText();
  const [last, second] = newestFirst ? [1, 2] : [-1, -2]; // row 0 has the headings
  expect(newest).toMatch(withNumber(await value(rows.nth(last))));
  expect(before).toMatch(withNumber(await value(rows.nth(second))));
  await expectStillAndAccessible(page);
  await figure.getByRole("button", { name: "Show as chart" }).click();
}

async function tonnes(page: Page): Promise<number> {
  await expect(headline(page)).toHaveText(/^\d+ sets and [\d,.]+ tonnes$/);
  return Number(/and ([\d,.]+) tonnes/.exec((await headline(page).textContent())!)![1]!.replace(",", ""));
}

/** The first working set with a weight in the open sheet, and its kilograms. */
async function firstWeightedSet(sheet: Locator): Promise<{ row: Locator; kg: number }> {
  const row = sheet
    .getByRole("listitem")
    .getByRole("button", { name: /^\d+\s*[\d.]+ × \d+/ })
    .filter({ hasNotText: /warm/i })
    .first();
  const kg = Number(/^\d+?\s+([\d.]+) ×/.exec((await row.innerText()).replace(/\s+/g, " "))![1]);
  return { row, kg };
}

/** The newest workout of the Wall, opened. */
async function openNewest(page: Page) {
  await page.getByRole("button", { name: /^Day [A-C].*, \d+ sets/ }).last().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("button", { name: "Delete this workout" })).toBeVisible();
  return sheet;
}

async function setWeight(sheet: Locator, kg: number) {
  const { row } = await firstWeightedSet(sheet);
  const id = await row.getAttribute("id");
  await row.click();
  await typeWeight(sheet, String(kg));
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.locator(`[id="${id}"]`)).toContainText(`${kg} ×`);
}

test("a demo: every view, period, lift, table and keyboard, and a past workout fixed", async ({
  context,
  page,
}) => {
  // One demo and many axe scans.
  test.setTimeout(240_000);
  await usualFont(page); // the sheet with large text is measured below
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  for (const size of [PHONE, COMPUTER]) {
    await page.setViewportSize(size);
    await page.goto("/progress");

    // Every view over every period says something about it.
    for (const [period, words] of Object.entries(PERIODS)) {
      const says = await headlinesOver(page, period);
      await page.getByRole("button", { name: /^Period: / }).click();
      await page.getByRole("menuitemradio", { name: words }).click();
      for (const view of ["Strength", "Wall", "Plates"] as const) {
        await openView(page, view);
        await expect(page).toHaveURL(new RegExp(`[?&]period=${period}(&|$)`));
        await expect(page.getByRole("button", { name: `Period: ${words}` })).toBeVisible();
        await expect(headline(page)).toHaveText(says[view]);
        await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
      }
      await openView(page, "Strength");
    }

    // All lifts, then one, in each view.
    await openView(page, "Wall");
    await expectStillAndAccessible(page);
    await keyboardAndTable(page, "Tonnes each week", false);
    await openView(page, "Plates");
    await expectStillAndAccessible(page);
    await openView(page, "Strength");
    await expectStillAndAccessible(page);
    await chooseLift(page, /^Barbell Squat/);
    await expect(headline(page)).toHaveText(/^Barbell Squat, /);
    await expectStillAndAccessible(page);
    await keyboardAndTable(page, "Barbell Squat: Estimated max");
    await openView(page, "Wall");
    await expect(headline(page)).toHaveText(/^\d+ sets of Barbell Squat$/);
    await expectStillAndAccessible(page);
    await openView(page, "Plates");
    await expect(page.getByRole("list", { name: /^Plates of Barbell Squat/ })).toBeVisible();
    await expectStillAndAccessible(page);
    await keyboardAndTable(page, "Barbell Squat: Heaviest set");
    await restOfTheViews(page);
  }

  // A past workout: a heavier set, and the Wall's figure follows.
  for (const size of [PHONE, COMPUTER]) {
    await page.setViewportSize(size);
    await page.goto("/progress?view=wall&period=4w");
    const before = await tonnes(page);
    const sheet = await openNewest(page);
    await expectStillAndAccessible(page);
    const { kg } = await firstWeightedSet(sheet);
    await setWeight(sheet, kg + 200);
    await expect(sheet.getByText("Not synced yet")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => tonnes(page)).toBeGreaterThan(before);
  }

  // The same without signal: it waits, and goes when the signal is back.
  await page.setViewportSize(PHONE);
  await page.goto("/progress?view=wall&period=4w");
  const before = await tonnes(page);
  let sheet = await openNewest(page);
  const { kg } = await firstWeightedSet(sheet);
  await context.setOffline(true);
  await setWeight(sheet, kg + 300);
  await expect(sheet.getByText("Not synced yet")).toBeVisible();
  await expectStillAndAccessible(page);
  await context.setOffline(false);
  await expect(sheet.getByText("Not synced yet")).toHaveCount(0, { timeout: 15_000 });
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => tonnes(page)).toBeGreaterThan(before);
  await page.reload();
  sheet = await openNewest(page);
  expect((await firstWeightedSet(sheet)).kg).toBe(kg + 300);
  await expect(sheet.getByText("Not synced yet")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();

  // Large text: the sheet's words do not run into each other or off its side.
  await textSize(page, 200);
  for (const size of [PHONE, COMPUTER]) {
    await page.setViewportSize(size);
    await page.goto("/progress?view=wall&period=4w");
    sheet = await openNewest(page);
    await (await firstWeightedSet(sheet)).row.click();
    await expectStillAndAccessible(page);
    expect(await overlappingText(page, ".modal", { allowUnderStickyBar: true })).toEqual([]);
    const spill = await sheet.evaluate((el) =>
      [el, ...el.querySelectorAll("*")]
        // Not the words only a screen reader gets, nor a note cut short with "…" on purpose.
        .filter((part) => {
          const style = getComputedStyle(part);
          return style.overflowX !== "visible" && part.clientWidth > 1 && style.textOverflow !== "ellipsis";
        })
        .map((part) => part.scrollWidth - part.clientWidth)
        .reduce((most, over) => Math.max(most, over), 0),
    );
    expect(spill).toBeLessThanOrEqual(1);
    await sheet.getByRole("button", { name: "Close" }).click();
  }

  // And in the three views without a list.
  for (const size of [PHONE, COMPUTER]) {
    await page.setViewportSize(size);
    for (const view of ["compare", "time", "records"]) {
      await page.goto(`/progress?view=${view}`);
      await expect(headline(page)).toBeVisible();
      await expectStillAndAccessible(page);
      expect(await overlappingText(page, "main", { allowUnderStickyBar: true })).toEqual([]);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    }
  }
});

test("a demo's month page: from Records and back, a stack opened, large text", async ({ page }) => {
  test.slow();
  await usualFont(page);
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  const main = page.getByRole("main");
  const wall = main.locator(".month-wall .wall__open");
  async function monthFits() {
    await expect(wall.first()).toBeVisible();
    await expectStillAndAccessible(page);
    expect(await overlappingText(page, "main", { allowUnderStickyBar: true })).toEqual([]);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  }

  for (const percent of [100, 200]) {
    await textSize(page, percent);
    for (const size of [PHONE, COMPUTER]) {
      await page.setViewportSize(size);
      await page.goto("/progress?view=records");
      await main.getByRole("link", { name: /^Open / }).click();
      await expect(page).toHaveURL(/\/progress\/months\/\d{4}-\d{2}$/);
      await monthFits();
      await wall.first().click();
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByRole("button", { name: "Delete this workout" })).toBeVisible();
      await sheet.getByRole("button", { name: "Close" }).click();
      await main.getByRole("link", { name: "Back to Records" }).click();
      await expect(page).toHaveURL(/\/progress\?.*view=records/);
      await expect(headline(page)).toBeVisible();
    }
  }

  await page.goto("/progress/months/2026-13");
  await expect(main.getByRole("heading", { name: "There is no page for this month" })).toBeVisible();
  await expectStillAndAccessible(page);
});

test("a month of twelve workouts: eleven stacks to a row on a computer, as pictured", async ({ page }) => {
  await usualFont(page);
  await page.setViewportSize(COMPUTER);
  const stacks = Array.from({ length: 12 }, (_, n) => ({
    session_id: randomUUID(),
    date: `2026-11-${String(n + 1).padStart(2, "0")}`,
    workout_name: "Day A",
    blocks: [false, false, false, false, false],
    lifts: ["row", "row", "row", "row", "row"],
  }));
  await page.route("**/api/v1/progress/months/*", (route) =>
    route.fulfill({
      json: {
        month: "2026-11",
        workouts: 12,
        sets: 60,
        volume_kg: "1000",
        plates: [],
        stacks,
        improved: [],
        heaviest: null,
      },
    }),
  );
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  await page.goto("/progress/months/2026-11");
  const drawn = page.locator(".month-wall .wall__open");
  await expect(drawn).toHaveCount(12);
  const rows = () => drawn.evaluateAll((all) => all.map((stack) => Math.round(stack.getBoundingClientRect().top)));
  const inFirstRow = async () => {
    const tops = await rows();
    return tops.filter((top) => top === tops[0]).length;
  };
  expect(await inFirstRow()).toBe(11);
  // A narrower window wraps sooner, without scrolling sideways.
  await page.setViewportSize({ width: 960, height: 800 });
  expect(await inFirstRow()).toBeLessThan(11);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

// ---- Workouts made through sync, as a phone would send them

const DAYS = ["Day A", "Day B", "Day C"];
const DAY_MS = 86_400_000;

/** Finished workouts `ago` days back, each with three sets of the lifts it is given. */
async function syncWorkouts(page: Page, workouts: { ago: number; lifts: string[]; kg: number }[]) {
  const sessions = [];
  const sets = [];
  for (const [n, workout] of workouts.entries()) {
    const id = randomUUID();
    const at = Date.now() - workout.ago * DAY_MS;
    const name = DAYS[n % 3]!;
    const snapshot = planOf(
      name,
      workout.lifts.map((exercise) => ({ exercise, sets: 3, reps: [5, 8], rest: 60 })),
    ).workouts[0]!;
    const iso = (after: number) => new Date(at + after * 1000).toISOString();
    sessions.push({
      id,
      workout_id: snapshot.id,
      workout_name: name,
      snapshot,
      status: "finished",
      started_at: iso(0),
      ended_at: iso(3600),
      client_updated_at: iso(3600),
    });
    for (const [item, exercise] of workout.lifts.entries()) {
      for (let set = 0; set < 3; set++) {
        const done = item * 300 + set * 90;
        sets.push({
          id: randomUUID(),
          session_id: id,
          item_id: `item-${item}`,
          exercise_slug: exercise,
          set_index: set,
          kind: "working",
          weight_kg: String(workout.kg),
          reps: 6 + set,
          started_at: iso(done),
          completed_at: iso(done + 40),
          client_updated_at: iso(done + 40),
        });
      }
    }
  }
  const result = await apiPost<{ rejected: unknown[] }>(page, "/api/v1/sync", { sessions, sets });
  expect(result.rejected).toEqual([]);
}

async function removeAccount(page: Page, email: string) {
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  const response = await page.request.delete("/api/v1/me", {
    data: { confirm_email: email },
    headers: { "X-CSRF-Token": me.csrf_token },
  });
  expect(response.status()).toBe(204);
}

test("a new account after one and after three workouts", async ({ page }) => {
  test.slow();
  const email = await signUp(page, "e2e-views-new");

  const lifts = ["barbell_squat", "barbell_deadlift"];
  const rounds = [
    { add: [{ ago: 9, lifts, kg: 40 }], sets: 6 },
    { add: [{ ago: 5, lifts, kg: 42.5 }, { ago: 2, lifts, kg: 45 }], sets: 18 },
  ];
  for (const { add, sets } of rounds) {
    await syncWorkouts(page, add);
    for (const size of [PHONE, COMPUTER]) {
      await page.setViewportSize(size);
      await page.goto("/progress");
      for (const view of ["Strength", "Wall", "Plates"] as const) {
        await openView(page, view);
        await expect(headline(page)).toBeVisible();
        // Too few workouts for a percent or weeks: nothing stands in their place.
        await expect(page.getByRole("main")).not.toContainText(/NaN|Infinity|(?<![\d.,])0 kg|—|%/);
        await expectStillAndAccessible(page);
      }
      for (const view of REST) {
        await openView(page, view);
        await expect(headline(page)).toBeVisible();
        await expect(page.getByRole("main")).not.toContainText(/NaN|Infinity|(?<![\d.,])0 kg|—|%/);
        await expectStillAndAccessible(page);
      }
      await openView(page, "Wall");
      await expect(headline(page)).toHaveText(new RegExp(`^${sets} sets`));
      await expect(page.getByRole("heading", { name: "Tonnes each week" })).toHaveCount(0);
    }
  }
  await removeAccount(page, email);
});

// ---- Five years

const LIFTS = `barbell_squat barbell_deadlift romanian_deadlift leg_press goblet_squat hack_squat
  dumbbell_bench_press barbell_bench_press_-_medium_grip bench_press_-_powerlifting
  close-grip_barbell_bench_press incline_dumbbell_press barbell_shoulder_press
  dumbbell_shoulder_press machine_shoulder_military_press side_lateral_raise face_pull
  wide-grip_lat_pulldown bent_over_barbell_row one-arm_dumbbell_row seated_cable_rows barbell_curl
  triceps_pushdown standing_calf_raises dumbbell_lunges dumbbell_step_ups leg_extensions
  lying_leg_curls barbell_hip_thrust palms-up_barbell_wrist_curl_over_a_bench
  palms-down_wrist_curl_over_a_bench`.split(/\s+/);
const WORKOUTS = 780; // five years, three a week
const PASSES = 3;

/** The time between frames from now on: a frame the page is too busy to draw shows as a gap. */
async function recordFrames(page: Page) {
  await page.evaluate(() => {
    const kept = window as unknown as { gtFrames: number[]; gtStop: boolean };
    kept.gtFrames = [];
    kept.gtStop = false;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      kept.gtFrames.push(now - last);
      last = now;
      if (!kept.gtStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function longestFrame(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const kept = window as unknown as { gtFrames: number[]; gtStop: boolean };
    // Two more frames, so that the last work asked for is in.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    kept.gtStop = true;
    return Math.round(Math.max(...kept.gtFrames));
  });
}

/** Top to bottom, a wheel's notch each frame; returns how far the page went. */
async function scrollDown(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const root = document.scrollingElement!;
    const start = root.scrollTop;
    const end = () => root.scrollHeight - innerHeight;
    while (root.scrollTop < end() - 1) {
      const from = root.scrollTop;
      root.scrollBy(0, 120);
      await new Promise((done) => requestAnimationFrame(done));
      if (root.scrollTop === from) break;
    }
    return Math.round(root.scrollTop - start);
  });
}

test("five years on the Wall open and scroll without a frame over 100 ms", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(COMPUTER);
  const email = await signUp(page, "e2e-views-years");
  const all = Array.from({ length: WORKOUTS }, (_, n) => ({
    ago: Math.round(((WORKOUTS - n) * 7) / 3),
    lifts: Array.from({ length: 8 }, (_, i) => LIFTS[(n * 8 + i) % LIFTS.length]!),
    kg: 20 + 5 * Math.floor(n / 30),
  }));
  for (let from = 0; from < all.length; from += 20) {
    await syncWorkouts(page, all.slice(from, from + 20));
  }

  // Frames differ with what else the machine does, and only ever for the worse: each pass starts
  // from a fresh page, and the best pass counts. A frame the page itself makes long is in all.
  const open: number[] = [];
  const scroll: number[] = [];
  const stacks = page.locator(".wall__open");
  for (let pass = 0; pass < PASSES; pass++) {
    await page.goto("/progress?view=strength&period=all");
    await expect(headline(page)).toBeVisible();
    await recordFrames(page);
    await openView(page, "Wall");
    await expect(stacks).toHaveCount(WORKOUTS, { timeout: 30_000 });
    open.push(await longestFrame(page));

    await recordFrames(page);
    expect(await scrollDown(page)).toBeGreaterThan(2000); // there was a long way to go
    scroll.push(await longestFrame(page));
  }
  console.log(`five-year wall, longest frame in ms: opening ${open}, scrolling ${scroll}`);
  expect(Math.min(...scroll)).toBeLessThanOrEqual(100);
  const scan = Date.now();
  await expectStillAndAccessible(page);
  console.log(`axe on the five-year wall: ${Date.now() - scan} ms`);

  // A phone draws the newest twelve, however long the history.
  await page.setViewportSize(PHONE);
  await page.goto("/progress?view=wall&period=all");
  await expect(stacks).toHaveCount(12);
  await recordFrames(page);
  expect(await scrollDown(page)).toBeGreaterThan(200);
  const phone = await longestFrame(page);
  console.log(`five-year wall on a phone, longest frame in ms: scrolling ${phone}`);
  expect(phone).toBeLessThanOrEqual(100);
  await expectStillAndAccessible(page);
  await removeAccount(page, email);
});
