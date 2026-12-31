// Where Today's parts stand (spec redesign §2.3 and §3), measured, since jsdom has no layout.
// What the server says is answered in the browser, so each state is the same on every run.
import { expect, type Page, test } from "@playwright/test";

import { followPlan, overlappingText, planOf, signUp, textSize, usualFont } from "./helpers";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const onePress = () =>
  planOf("Invented day", [
    { exercise: "romanian_deadlift", sets: 2, reps: [8, 8], kg: "70", rest: 90 },
  ]);

test.beforeEach(({ page }) => usualFont(page)); // this file measures layout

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
const HEIGHTS = [568, 600, 640, 657, 667, 700, 701, 733, 789, 800, 801, 812, 844];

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
      // A status bar comes only with a taller phone.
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

// The round tools are drawn 44 px across: their top is what stands 2 px under the status bar.
test("the top of a phone page: 2 px under the status bar, unchanged without one", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await signUp(page, "e2e-layout-top");
  // Today's answer replaces the page that says it is loading, its tools with it (R3-45): measured
  // before that, the link can be gone between being found and being measured.
  await expect(page.getByRole("heading", { name: "Your first plate is waiting" })).toBeVisible();
  const settings = 'a[aria-label="Settings"]';
  await expect.poll(async () => (await box(page, settings)).y).toBeCloseTo(20, 0);
  await insets(page, 47, 34);
  await expect.poll(async () => (await box(page, settings)).y).toBeCloseTo(49, 0);
});

const NAMES = {
  short: ["Day A", "Day B", "Day C"],
  long: ["Day A: squat and push", "Day B: hinge and press", "Day C: pull and legs"],
};

/** The weekday plan's Today with Day B offered, Day A done and Day C next, under these names. */
async function weekOf(page: Page, names: string[]) {
  await page.route("**/api/v1/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      week: { workout_id: string; name: string; state: string; predicted_s: number }[];
      workouts: object[];
      next: { workout_id: string; date: string } | null;
    };
    // Before the plan is followed there is no week to change.
    if (body.week.length < 3) return route.fulfill({ response });
    body.week.forEach((workout, index) => {
      workout.name = names[index]!;
      workout.state = ["done", "today", "upcoming"][index]!;
    });
    const { workout_id, name, predicted_s } = body.week[1]!;
    body.workouts = [{ workout_id, name, predicted_s, reason: "weekday" }];
    body.next = { workout_id: body.week[2]!.workout_id, date: "2026-12-25" };
    await route.fulfill({ response, json: body });
  });
}

/** Where the first line of an element's text has its baseline. */
const baseline = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    // An empty inline box stands on the baseline; the wrapper keeps it in the text's own line.
    const wrapper = document.createElement("span");
    const mark = document.createElement("span");
    mark.style.cssText = "display:inline-block;width:0;height:0";
    wrapper.append(mark, ...element.childNodes);
    element.append(wrapper);
    const { bottom } = mark.getBoundingClientRect();
    mark.remove();
    element.replaceChildren(...wrapper.childNodes);
    return bottom;
  });

for (const width of [1100, 1180, 1440]) {
  for (const length of ["short", "long"] as const) {
    test(`desktop ${width}, ${length} names: title and week line share a row, the short line runs under both`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await signUp(page, "e2e-layout-week");
      await weekOf(page, NAMES[length]);
      await followPlan(page, {
        ...onePress(),
        schedule: "weekdays",
        workouts: NAMES[length].map((name, index) => ({
          ...onePress().workouts[0]!,
          id: crypto.randomUUID(),
          name,
          weekday: index * 2,
        })),
      } as ReturnType<typeof planOf>);
      await expect(page.locator(".frame__aside")).toBeVisible();

      const head = await box(page, ".frame__head");
      const title = await box(page, ".frame__title");
      const line = await box(page, ".frame__subtitle");
      const week = await box(page, ".frame__aside");
      expect(week.x).toBeGreaterThanOrEqual(title.right + 20 - 0.5);
      expect(week.right).toBeCloseTo(head.right, 0);
      expect(week.width).toBeLessThanOrEqual(head.width * 0.4 + 1);
      expect(line.x).toBeCloseTo(title.x, 0);
      expect(line.width).toBeCloseTo(head.width, 0);
      const text = await page.locator(".frame__aside").evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
        return { lines: lines.size, bottom: range.getBoundingClientRect().bottom };
      });
      // The week line's box is as high as one title line at least, so its words are measured.
      // Up to two lines of it fit beside the title and push nothing down.
      if (text.lines <= 2) {
        expect(line.y - title.bottom).toBeLessThanOrEqual(4.5);
        expect(text.bottom).toBeLessThanOrEqual(line.y);
      }
      // One line stands on the title's baseline.
      if (text.lines === 1) {
        const off = (await baseline(page, ".frame__aside")) - (await baseline(page, ".frame__title"));
        expect(Math.abs(off)).toBeLessThanOrEqual(2);
      }
      // Whether a long name fits on one line is up to the device's font.
      if (width === 1440 && length === "short") expect(title.height).toBeLessThan(50);
      console.log(
        `HEAD ${width} ${length}: title ${Math.round(title.height)}, week ${Math.round(week.width)}px ${text.lines} line(s), gap ${Math.round(line.y - title.bottom)}`,
      );
    });
  }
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

for (const [where, size] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test(`a later day without a known workout, ${where}: space between the list and the plate`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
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
}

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
  expect((await box(page, ".today__dock .button--primary")).y).toBeCloseTo(message.bottom, 0);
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

// Too low for the content, or the text too large: the buttons scroll with the page.
for (const { width, height, text } of [
  { width: 390, height: 844, text: 200 },
  { width: 360, height: 640, text: 100 },
  { width: 375, height: 600, text: 100 },
]) {
  for (const state of ["first day", "a plan"]) {
    test(`${state} at ${width}×${height}, text ${text}%: the buttons cover nothing`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await signUp(page, "e2e-layout-low");
      await textSize(page, text);
      if (state === "a plan") await followPlan(page, onePress());
      const plate = page.locator(".today__plate .plate");
      await expect(plate).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));

      // The plate and its words end before the buttons begin.
      const whole = await box(page, ".today__plate");
      const dock = await box(page, ".today__dock");
      expect(dock.y).toBeGreaterThanOrEqual(whole.bottom);
      // And nothing floats over the buttons once they are reached.
      const button = page.locator(".today__dock").getByRole("button").first();
      await button.scrollIntoViewIfNeeded();
      await button.click({ trial: true });
      expect(await overlappingText(page, ".frame")).toEqual([]);
    });
  }
}

// The widest letters a device may have, with the largest text: what stands side by side goes under
// each other then, and the page never scrolls sideways.
test("wide letters and text 200%: Today, Adjust, Swap, Lift and Rest are no wider than the phone", async ({
  page,
}) => {
  const wider: string[] = [];
  const measure = async (screen: string) => {
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--font", "Verdana, 'DejaVu Sans', sans-serif"),
    );
    const parts = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("[role=dialog], [role=dialog] *, main, main *")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 200)
        .filter((el) => getComputedStyle(el).overflowX !== "visible" || el === document.documentElement)
        .map((el) => `${el.tagName}.${el.className}: ${el.scrollWidth - el.clientWidth} px`),
    );
    wider.push(...parts.map((part) => `${screen}: ${part}`));
  };
  await page.setViewportSize({ width: 375, height: 667 });
  await signUp(page, "e2e-layout-wide");
  await textSize(page, 200);
  await followPlan(page, onePress());

  await expect(page.getByRole("button", { name: "Adjust" })).toBeVisible();
  await measure("Today");
  await page.getByRole("button", { name: "Adjust" }).click();
  await measure("Adjust today");
  await page.getByRole("button", { name: /^Swap / }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
  await measure("Swap");
  await page.getByRole("searchbox").fill("row");
  await page.getByRole("dialog").getByRole("button", { name: /^One-Arm Dumbbell Row/ }).click();
  await measure("the check");
  await page.getByRole("dialog").getByRole("button", { name: "Swap", exact: true }).click();
  await page.getByRole("button", { name: "Start workout" }).last().click();
  await expect(page.getByRole("button", { name: "Set done" })).toBeVisible();
  await measure("Lift");
  await page.getByRole("button", { name: "Set done" }).click();
  await page.getByRole("button", { name: "Set done" }).click(); // the other side
  await expect(page.getByRole("button", { name: "Skip rest" })).toBeVisible();
  await measure("Rest");
  expect(wider).toEqual([]);
});

for (const [width, height] of [
  [390, 844],
  [375, 667],
] as const) {
  test(`normal text at ${width}×${height}: Start floats in the first screen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signUp(page, "e2e-layout-start-first");
    await followPlan(page, onePress());
    await expect(page.locator(".today__dock")).toHaveCSS("position", "fixed");
    expect((await box(page, ".today__dock .button--primary")).bottom).toBeLessThanOrEqual(height);
  });
}

// Spec §3: Start is on the first screen. A lift's plate has one line more under it than a workouts
// plate, a long name stands under a plate as well (Day A's is the sample plan's longest), and a
// workout still waiting from earlier in the week has the longest short line.
const SAMPLE_DAYS = [
  { day: 0, slug: "barbell_bench_press_-_medium_grip", lift: "Barbell Bench Press - Medium Grip", now: "50" },
  { day: 1, slug: "romanian_deadlift", lift: "Romanian Deadlift", now: "60" },
  { day: 2, slug: "leg_press", lift: "Leg Press", now: "100" },
];

for (const { day, slug, lift, now } of SAMPLE_DAYS) {
  test(`the sample plan's day ${day + 1} on low phones: all of Start is above the tab bar`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await signUp(page, "e2e-layout-low-start");
    await page.route("**/api/v1/today", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        week: { workout_id: string; name: string; state: string; predicted_s: number }[];
        workouts: object[];
      };
      if (body.week.length > 0) {
        body.week.forEach((workout, index) => (workout.state = index === day ? "waiting" : "upcoming"));
        const { workout_id, name, predicted_s } = body.week[day]!;
        body.workouts = [{ workout_id, name, predicted_s, reason: "waiting" }];
      }
      await route.fulfill({ response, json: body });
    });
    await page.route("**/api/v1/progress/board*", (route) =>
      route.fulfill({
        json: {
          goal: {
            family: "weight",
            slug, // the day's own, or the phone works out another goal in its place
            name: lift,
            next: String(Number(now) + 5),
            now,
            to_go: "5",
            fraction: 0.9,
          },
          nearly: [],
          stacks: [],
          plates: [],
          plates_total: 0,
        },
      }),
    );
    await page.getByRole("button", { name: "Use the sample plan" }).click();
    await expect(page.getByRole("button", { name: "Start workout" })).toBeVisible();
    await expect(page.getByText(`You're at ${now} kg now`)).toBeVisible();
    // The short line comes with the list, and may take a line more.
    await expect(page.getByRole("list", { name: "In this workout" })).toBeVisible();

    const hidden: string[] = [];
    for (const [width, height] of [
      [375, 553],
      [375, 600],
      [360, 640],
      [390, 640],
    ] as const) {
      await page.setViewportSize({ width, height });
      // The smaller plate comes with the next frames' media query.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      const start = await box(page, ".today__dock .button--primary");
      const bar = await box(page, ".tab-bar__nav");
      if (start.bottom > bar.y) hidden.push(`${width}x${height}: ${Math.round(start.bottom - bar.y)} px`);
      expect(await overlappingText(page, ".frame")).toEqual([]);
    }
    expect(hidden).toEqual([]);
  });
}

const longDay = () =>
  planOf(
    "Invented day",
    [
      "barbell_squat",
      "romanian_deadlift",
      "leg_press",
      "face_pull",
      "side_lateral_raise",
      "dumbbell_shoulder_press",
      "barbell_bench_press_-_medium_grip",
      "one-arm_dumbbell_row",
      "barbell_curl",
      "seated_calf_raise",
      "plank",
    ].map((exercise) => ({ exercise, sets: 2, reps: [8, 8] as [number, number], kg: "20", rest: 60 })),
  );

for (const [where, size, home] of [
  ["a phone with a home indicator", PHONE, 34],
  ["a low phone", { width: 375, height: 667 }, 0],
  ["the desktop", { width: 1440, height: 700 }, 0],
] as const) {
  test(`Adjust today with a long list on ${where}: nothing shows under the button, and the end is reached`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await signUp(page, "e2e-layout-adjust-foot");
    await insets(page, 0, home);
    await followPlan(page, longDay());
    await page.getByRole("button", { name: "Adjust" }).click();
    const panel = page.locator(".modal__panel");
    await expect(page.getByRole("switch")).toHaveCount(11);
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

    const places = async () => {
      const sheet = await box(page, ".modal__panel");
      const foot = await box(page, ".adjust__foot");
      const button = await box(page, ".adjust__foot .button");
      return { under: sheet.bottom - foot.bottom, room: sheet.bottom - button.bottom, foot };
    };
    const [top, more] = [await places(), await panel.evaluate((el) => el.scrollHeight - el.clientHeight)];
    expect(more).toBeGreaterThan(50); // the list is longer than the sheet
    await panel.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const end = await places();

    for (const at of [top, end]) {
      expect(Math.abs(at.under)).toBeLessThan(1);
      expect(at.room).toBeGreaterThan(home + 8); // clear of the home indicator
    }
    expect(Math.abs(end.room - top.room)).toBeLessThan(1); // the button does not move
    expect((await box(page, ".adjust__add")).bottom).toBeLessThanOrEqual(end.foot.y + 0.5);
  });
}

for (const [where, size, home] of [
  ["a phone with a home indicator", PHONE, 34],
  ["a low phone", { width: 375, height: 667 }, 0],
] as const) {
  test(`text 200% on ${where}: nothing shows under the buttons of Lift and Rest`, async ({ page }) => {
    await page.setViewportSize(size);
    await signUp(page, "e2e-layout-field-foot");
    await textSize(page, 200);
    await insets(page, 0, home);
    await followPlan(page, onePress());

    const check = async (screen: "lift" | "rest") => {
      const field = page.locator(`.${screen}`);
      const more = await field.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(more, `${screen} is taller than the phone`).toBeGreaterThan(0);
      for (const end of [false, true]) {
        await field.evaluate((el, down) => el.scrollTo(0, down ? el.scrollHeight : 0), end);
        const bar = await box(page, `.${screen}__actions`);
        const button = await box(page, `.${screen}__actions .button >> nth=0`);
        expect(Math.abs(size.height - bar.bottom), `${screen}: under the bar`).toBeLessThan(1);
        expect(size.height - button.bottom, `${screen}: room`).toBeGreaterThan(home + 8);
      }
    };
    await page.getByRole("button", { name: "Start workout" }).last().click();
    await expect(page.getByRole("button", { name: "Set done" })).toBeVisible();
    await check("lift");
    await page.getByRole("button", { name: "Set done" }).click();
    await expect(page.getByRole("button", { name: "Skip rest" })).toBeVisible();
    await check("rest");
  });
}
