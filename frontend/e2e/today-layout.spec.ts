// Where Today's parts stand (spec redesign §2.3 and §3), measured, since jsdom has no layout.
// What the server says is answered in the browser, so each state is the same on every run.
import { expect, type Page, test } from "@playwright/test";

import { followPlan, planOf, signUp } from "./helpers";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const onePress = () =>
  planOf("Invented day", [
    { exercise: "romanian_deadlift", sets: 2, reps: [8, 8], kg: "70", rest: 90 },
  ]);

/** The box of the one element `selector` names, once it is there. */
async function box(page: Page, selector: string) {
  const element = page.locator(selector).filter({ visible: true });
  await expect(element).toHaveCount(1);
  const found = (await element.boundingBox())!;
  return { ...found, right: found.x + found.width, bottom: found.y + found.height };
}

/** A phone's status bar and home indicator, as `env(safe-area-inset-*)` reports them. */
async function insets(page: Page, top: number, bottom: number) {
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, bottom } });
}

/** A finished history and no plan, as after one was deleted; `active`: a workout is going on. */
async function noPlan(page: Page, active: boolean) {
  await page.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    const session = active ? "00000000-0000-4000-8000-0000000000c1" : null;
    await route.fulfill({ response, json: { ...body, active_session_id: session } });
  });
  await page.route("**/api/v1/progress/board*", (route) =>
    route.fulfill({
      json: {
        goal: {
          family: "workouts",
          slug: null,
          name: null,
          next: "50",
          now: "32",
          to_go: "18",
          fraction: 0.64,
        },
        nearly: [],
        stacks: [],
        plates: [],
        plates_total: 0,
      },
    }),
  );
}

/** How far the words under the plate reach below the top of the floating buttons; <= 0 is clear. */
const covered = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(0, 0);
    const words = document.querySelector(".today__now")!.getBoundingClientRect();
    const dock = document.querySelector(".today__dock")!.getBoundingClientRect();
    return Math.round(words.bottom - dock.top);
  });

const WIDTHS = [360, 375, 390, 430];
/** Every height where something was measured as covered, and either side of the threshold. */
const HEIGHTS = [640, 657, 667, 700, 701, 733, 789, 800, 801, 812, 844];

for (const state of ["choose", "resume", "failed", "resume with insets", "failed with insets"]) {
  test(`choose a plan (${state}): the buttons leave the plate's words clear`, async ({ page }) => {
    await signUp(page, "e2e-layout-choose");
    await page.setViewportSize(PHONE);
    const withInsets = state.endsWith("insets");
    await noPlan(page, state.startsWith("resume"));
    if (state.startsWith("failed")) {
      await page.route("**/api/v1/plans/**", (route) =>
        route.request().method() === "POST" ? route.fulfill({ status: 500 }) : route.continue(),
      );
    }
    await page.goto("/");
    await expect(page.locator(".today__now")).toBeVisible();
    if (withInsets) await insets(page, 47, 34);
    if (state.startsWith("failed")) {
      await page.getByRole("button", { name: "Use the sample plan" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
    }
    const overlaps: string[] = [];
    for (const width of WIDTHS) {
      // Under 640 the page scrolls; a status bar comes only with a taller phone.
      for (const height of HEIGHTS.filter((h) => !withInsets || h >= 701)) {
        await page.setViewportSize({ width, height });
        // The smaller plate comes with the next frames' media query.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        const by = await covered(page);
        if (by > 0) overlaps.push(`${width}x${height}: ${by} px`);
      }
    }
    expect(overlaps).toEqual([]);
  });
}

for (const width of [375, 390]) {
  test(`text at 200%: the tab labels stay apart and in the bar at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signUp(page, "e2e-layout-tabs");
    await page.evaluate(() =>
      document.documentElement.style.setProperty("font-size", "200%", "important"),
    );
    const labels = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".tab-bar__link"), (link) => {
        const range = document.createRange();
        range.selectNodeContents(link.lastChild!);
        const { left, right, bottom } = range.getBoundingClientRect();
        return { left, right, bottom };
      }),
    );
    const bar = await box(page, ".tab-bar__nav");
    expect(labels).toHaveLength(4);
    labels.forEach((label, index) => {
      expect(label.left).toBeGreaterThanOrEqual(bar.x + 2);
      expect(label.right).toBeLessThanOrEqual(bar.right - 2);
      expect(label.bottom).toBeLessThanOrEqual(bar.bottom);
      if (index > 0) expect(label.left - labels[index - 1]!.right).toBeGreaterThanOrEqual(2);
    });
  });
}

// The tool's 44 px target holds a 36 px button, so it is drawn 4 px below these figures.
test("the top of a phone page: 2 px under the status bar, unchanged without one", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-top");
  const settings = 'a[aria-label="Settings"]';
  await expect.poll(async () => (await box(page, settings)).y).toBeCloseTo(20, 0);
  await insets(page, 47, 34);
  await expect.poll(async () => (await box(page, settings)).y).toBeCloseTo(45, 0);
});

for (const width of [1100, 1440]) {
  test(`desktop ${width}: the week line at the title's right, the short line under the title`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await signUp(page, "e2e-layout-week");
    // Long names, as a library's own, and two workouts done.
    await page.route("**/api/v1/today", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        week: { workout_id: string; name: string; state: string }[];
        next: { workout_id: string; date: string } | null;
      };
      for (const [index, workout] of body.week.entries()) {
        workout.name = `Invented day ${index + 1}: a long name for the legs and the back`;
        workout.state = index < 2 ? "done" : "upcoming";
      }
      body.next = { workout_id: body.week[2]!.workout_id, date: "2026-12-25" };
      await route.fulfill({ response, json: body });
    });
    await followPlan(page, {
      ...onePress(),
      schedule: "weekdays",
      workouts: ["a", "b", "c"].map((name, index) => ({
        ...onePress().workouts[0]!,
        name,
        weekday: index * 2,
      })),
    } as ReturnType<typeof planOf>);
    await expect(page.locator(".frame__aside")).toBeVisible();

    const head = await box(page, ".frame__head");
    const title = await box(page, ".frame__title");
    const line = await box(page, ".frame__subtitle");
    const week = await box(page, ".frame__aside");
    expect(week.x).toBeGreaterThan(title.right);
    expect(week.y).toBeLessThan(title.bottom);
    expect(week.right).toBeCloseTo(head.right, 0);
    expect(week.width).toBeLessThanOrEqual(head.width * 0.45 + 1);
    expect(line.x).toBeCloseTo(title.x, 0);
    expect(line.y - title.bottom).toBeLessThanOrEqual(8);
  });
}

test("desktop: a short list leaves no gap, and the plate stands where drawn", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signUp(page, "e2e-layout-short");
  await followPlan(page, onePress());
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.locator(".today__plate .plate")).toBeVisible();

  const title = await box(page, ".frame__title");
  const line = await box(page, ".frame__subtitle");
  const list = await box(page, ".today__exercises");
  expect(line.y - title.bottom).toBeLessThanOrEqual(8);
  expect(list.y - line.bottom).toBeCloseTo(20, 0);
  expect((await box(page, ".today__plate .plate")).y).toBeCloseTo(84, 0);
});

test("a later day without a known workout: space between the list and the plate", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-choose-workout");
  await followPlan(page, onePress());
  await page.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    await route.fulfill({ response, json: { ...body, workouts: [], next: null } });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Choose a workout" })).toBeVisible();

  const list = await box(page, ".other-day");
  const plate = await box(page, ".today__plate");
  expect(plate.y - list.bottom).toBeGreaterThanOrEqual(40);
});

test("figures that failed are said at the page's margin", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-figures");
  await page.route("**/api/v1/progress/board*", (route) => route.fulfill({ status: 500 }));
  await followPlan(page, onePress());
  // The figures are tried a few times before they are given up on.
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 30_000 });

  for (const part of [".state__title", ".state__body", ".state .button"]) {
    expect((await box(page, `.today__plate ${part}`)).x).toBeCloseTo(20, 0);
  }
});

test("a failed Start is said on the page's own ground, edge to edge", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-start");
  await followPlan(page, onePress());
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Start workout" }).click();
  await expect(page.getByRole("alert")).toBeVisible();

  const message = await box(page, ".today__start-failed");
  expect(message.x).toBeLessThanOrEqual(0);
  expect(message.right).toBeGreaterThanOrEqual(PHONE.width);
  expect((await box(page, ".today__dock .button")).y).toBeCloseTo(message.bottom, 0);
});

test("sign out anyway is one line; could not save stands clear on Finish", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-finish");
  await page.route("**/api/v1/sync", (route) => route.abort());
  await followPlan(page, onePress());
  await page.getByRole("button", { name: "Start workout" }).click();
  await page.getByRole("button", { name: "Set done" }).click();
  await page.getByRole("button", { name: "Skip rest" }).click();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out" }).click();
  for (const width of [375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const anyway = page.getByRole("button", { name: "Sign out anyway" });
    await expect.poll(async () => (await anyway.boundingBox())!.height).toBeLessThanOrEqual(52);
  }
  await page.getByRole("button", { name: "Keep" }).click();

  await page.goto("/");
  await page.getByRole("button", { name: "Resume" }).click();
  // The rest from before the reload may still be running.
  const skip = page.getByRole("button", { name: "Skip rest" });
  await expect(skip.or(page.getByRole("button", { name: "Set done" }))).toBeVisible();
  if (await skip.isVisible()) await skip.click();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByText("Could not save on this phone")).toBeVisible();
  const gap = await page.evaluate(() => {
    const message = document.querySelector(".finish__done")!.previousElementSibling!;
    const above = message.previousElementSibling!.getBoundingClientRect();
    return message.getBoundingClientRect().top - above.bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(12);
});
