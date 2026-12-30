// The workout in the browser (spec redesign §4, §9).
//
// - The reference plan on a phone: Day A with three sets, a weight change, "+30 sec" and
//   "Skip rest", finished early, the summary and Save to plan.
// - A whole invented workout at 390 and at 1440 wide, with a warm-up, a superset, a one-sided and
//   a timed exercise: it costs one tap to start, one per set and one per skipped rest, nothing
//   else (the last set finishes it). Lift, Rest, All sets and Finish pass axe at both sizes.
// - The small phone (375 × 667) with a long name, a side and a superset line: Set done stays on
//   screen and no two pieces of text overlap, also with text at 200% (Review Focus 5).
// - Reduced motion: no animation runs on Lift, Rest or Finish (spec §2.8).
import { devices, expect, type Page, test } from "@playwright/test";

import {
  countTaps,
  createExercise,
  expectLift,
  expectNoAxeViolations,
  expectStillAndAccessible,
  followPlan,
  overlappingText,
  planOf,
  readSession,
  serverSession,
  sessionIdOf,
  settle,
  signUp,
  skipExercises,
  startFromOtherDay,
  taps,
  typeWeight,
  usualFont,
} from "./helpers";

const DAY_A = "Day A: squat and push";

// A phone as Playwright knows it, without its browser type, which only a whole file can set.
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices["Pixel 7"];

test.describe("the reference plan", () => {
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

test("log a workout from the reference plan and see the summary", async ({ page }) => {
  await signUp(page, "e2e-workout");

  await page.getByRole("button", { name: "Use the sample plan" }).click();
  // Whatever weekday the test runs on, start Day A from Other day.
  await startFromOtherDay(page, DAY_A);
  const sessionId = page.url().split("/").pop()!;

  // Day A opens with six mobility exercises; skip them to reach the squat and its warm-ups.
  await expectLift(page);
  await skipExercises(page, 6);
  await expect(page.getByText("Warm-up 1 of 2")).toBeVisible();

  // Set 1: a warm-up, one step (the user's increment for the equipment) heavier than suggested.
  const weight = page.getByLabel("weight", { exact: true });
  const suggested = await weight.inputValue();
  await page.getByRole("button", { name: "More weight" }).click();
  await expect(weight).not.toHaveValue(suggested);
  const heavier = Number(await weight.inputValue());
  expect(heavier).toBeGreaterThan(Number(suggested));
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Set done" }).click();

  // Rest: +30 sec, then skip.
  await expect(page.getByRole("heading", { name: "Rest" })).toBeVisible();
  await expect(page.getByText(/^Then .+ × \d+$/)).toBeVisible();
  await page.getByRole("button", { name: "+30 sec" }).click();
  await expect(page.locator(".rest__clock")).toHaveText(/^1:[23]\d$/);
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Skip rest" }).click();

  // Set 2: the heavier warm-up. Set 3: the first working set.
  await expect(page.getByText("Warm-up 2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Set done" }).click();
  await page.getByRole("button", { name: "Skip rest" }).click();
  await expect(page.getByText(/^Set 1 of \d$/)).toBeVisible(); // 2 in a deload week
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { name: "Rest" })).toBeVisible();

  // Finish early from All sets.
  await page.getByRole("button", { name: "Skip rest" }).click();
  await page.getByRole("button", { name: "All sets" }).click();
  await page.getByRole("button", { name: "Finish workout now" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${DAY_A} done` })).toBeVisible();
  await expect(page.getByText(/^\d+ minutes?, 1 set\b/)).toBeVisible(); // warm-ups do not count
  await expect(page.getByRole("button", { name: "Fix a set" })).toBeVisible();

  // What was left out was for that day only: the plan is not asked about.
  await expect(page.getByRole("button", { name: "Save to plan" })).toHaveCount(0);

  // The server has the finished session with the three sets, the weight change included. The
  // sets can be there before the finish is, so the status is waited for first.
  await expect.poll(async () => (await readSession(page, sessionId))?.status).toBe("finished");
  const session = await serverSession(page, sessionId, 3);
  expect(session.sets.map((s) => s.kind)).toEqual(["warmup", "warmup", "working"]);
  expect(Number(session.sets[0]!.weight_kg)).toBe(heavier);
  expect(session.sets[0]!.rest_taken_s).not.toBeNull();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/$/);
});
});

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const SMALL_PHONE = { width: 375, height: 667 };

const WHOLE = "Invented full workout";

/** The lines under the exercise's name on Lift: "Right side", "Set 1 of 2, left is next". */
function setLines(page: Page) {
  return page.locator(".lift__lines p");
}

for (const [size, screen] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test.describe(`a whole workout on the ${size}`, () => {
    test.use({ viewport: screen });

    test("one tap to start, one per set and one per skipped rest", async ({ page }) => {
      test.setTimeout(120_000);
      await signUp(page, `e2e-whole-${size}`);
      await followPlan(
        page,
        planOf(WHOLE, [
          { exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "60", rest: 60, warmup: true },
          {
            superset: [
              { exercise: "dumbbell_bench_press", reps: [8, 8], kg: "20" },
              { exercise: "one-arm_dumbbell_row", reps: [8, 8], kg: "20" },
            ],
            rounds: 2,
            rest: 60,
          },
          { exercise: "dumbbell_lunges", sets: 1, reps: [8, 8], kg: "10", rest: 30, side: "each" },
          { exercise: "plank", sets: 1, seconds: [30, 40], rest: 0 },
        ]),
      );

      await countTaps(page);
      let setsDone = 0;
      let restsSkipped = 0;
      const setDone = async (...lines: string[]) => {
        await expect(setLines(page)).toHaveText(lines);
        await page.getByRole("button", { name: "Set done" }).click();
        setsDone += 1;
      };
      const skipRest = async () => {
        await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
        await page.getByRole("button", { name: "Skip rest" }).click();
        restsSkipped += 1;
      };

      await page.getByRole("button", { name: "Start workout" }).click();
      const sessionId = await sessionIdOf(page);

      // The squat: its warm-up, then two working sets, each followed by a rest.
      await expect(page.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeVisible();
      await expect(setLines(page)).toHaveText(["Warm-up 1 of 1"]);
      await expectStillAndAccessible(page);
      await setDone("Warm-up 1 of 1");
      await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
      await expectStillAndAccessible(page);
      await skipRest();
      await setDone("Set 1 of 2");
      await skipRest();
      await setDone("Set 2 of 2");
      await skipRest();

      // The superset: no rest between its two exercises, a rest after each round.
      // All sets, for axe: a look, not part of the workout's taps.
      await expect(setLines(page)).toHaveText(["Set 1 of 2", "With One-Arm Dumbbell Row"]);
      const beforeLooking = await taps(page);
      await page.getByRole("button", { name: "All sets" }).click();
      const sheet = page.getByRole("dialog", { name: "All sets" });
      await expect(sheet.getByRole("button", { name: "Finish workout now" })).toBeVisible();
      await expectStillAndAccessible(page);
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toHaveCount(0);
      const looking = (await taps(page)) - beforeLooking;
      expect(looking).toBe(2);
      await setDone("Set 1 of 2", "With One-Arm Dumbbell Row");
      await expect(page.getByRole("heading", { level: 1, name: "One-Arm Dumbbell Row" })).toBeVisible();
      await setDone("Set 1 of 2", "With Dumbbell Bench Press");
      await skipRest();
      await setDone("Set 2 of 2", "With One-Arm Dumbbell Row");
      await setDone("Set 2 of 2", "With Dumbbell Bench Press");
      await skipRest();

      // One-sided: right, then left at once, then the rest.
      await setDone("Right side", "Set 1 of 1, left is next");
      await setDone("Left side", "Set 1 of 1");
      await skipRest();

      // Timed: seconds, not reps. The last set finishes the workout: no Finish to press.
      await expect(page.getByRole("heading", { level: 1, name: "Plank" })).toBeVisible();
      await expect(page.getByLabel("seconds", { exact: true })).toBeVisible();
      await setDone("Set 1 of 1");
      await expect(page.getByRole("heading", { level: 1, name: `${WHOLE} done` })).toBeVisible();

      expect({ setsDone, restsSkipped }).toEqual({ setsDone: 10, restsSkipped: 6 });
      expect((await taps(page)) - looking).toBe(1 + setsDone + restsSkipped);
      await expectStillAndAccessible(page);

      const session = await serverSession(page, sessionId, 10);
      expect(session.status).toBe("finished");
      expect(session.sets.map((s) => s.kind)).toEqual(["warmup", ...Array(9).fill("working")]);
      expect(session.sets.filter((s) => s.side).map((s) => s.side)).toEqual(["right", "left"]);
      expect(session.sets.at(-1)).toMatchObject({ exercise_slug: "plank", reps: null });
    });
  });
}

// Review Focus 5 and spec §9: a long name, a side and a superset line on the small phone, in
// English and in Ukrainian (names are data, so an invented Cyrillic name stands for them).
for (const [language, name] of [
  ["English", "Single-leg Romanian deadlift with dumbbells"],
  ["Ukrainian", "Румунська тяга на одній нозі з гантелями"],
] as const) {
  test.describe(`the small phone, a name in ${language}`, () => {
    test.use({ viewport: SMALL_PHONE });

    test("a long name with a side and a superset line fits, Set done on screen", async ({
      page,
    }) => {
      await usualFont(page); // whether it fits is measured below
      await signUp(page, "e2e-small-phone");
      const slug = await createExercise(page, {
        name,
        equipment: "dumbbell",
        unilateral: true,
      });
      await followPlan(
        page,
        planOf("Invented legs", [
          {
            superset: [
              { exercise: slug, reps: [8, 10], kg: "12", side: "each" },
              { exercise: "dumbbell_bench_press", reps: [8, 10], kg: "20" },
            ],
            rounds: 2,
            rest: 60,
          },
        ]),
      );
      await page.getByRole("button", { name: "Start workout" }).click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(setLines(page)).toHaveText([
        "Right side",
        "Set 1 of 2, left is next",
        "With Dumbbell Bench Press",
      ]);
      await settle(page);

      // At the default size everything fits: Lift (its own scroller) has nothing to scroll, so
      // nothing hides under the buttons, Set done is wholly on screen, and no text overlaps.
      const lift = page.locator(".lift");
      const fits = await lift.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
      expect(fits.scrollHeight).toBeLessThanOrEqual(fits.clientHeight);
      await expectSetDoneOnScreen(page);
      expect(await overlappingText(page, "main")).toEqual([]);

      // Text at 200% (a browser's text size setting): the plate and figures may scroll under the
      // buttons (workout.css), which stay on screen; nothing else overlaps.
      await page.evaluate(() =>
        document.documentElement.style.setProperty("font-size", "200%", "important"),
      );
      await settle(page);
      await expectSetDoneOnScreen(page);
      expect(await overlappingText(page, "main", { allowUnderStickyBar: true })).toEqual([]);
    });
  });
}

/** The whole of Set done inside the small phone's screen. */
async function expectSetDoneOnScreen(page: Page) {
  const done = await page.getByRole("button", { name: "Set done" }).boundingBox();
  expect(done).not.toBeNull();
  expect(done!.y).toBeGreaterThanOrEqual(0);
  expect(done!.y + done!.height).toBeLessThanOrEqual(SMALL_PHONE.height);
}

// Spec §9 on the desktop: Lift and Rest centred as in their pictures when the window has room,
// and when it has not (a window 1100 to 1250 wide, a short one, text at 200%) the leave bar
// drawn over the top still covers nothing, no text overlaps and none runs into the plate (the
// Rest clock did, in a wide font). "Not synced yet" is shown by
// turning the sync request down in the browser only, so the bar holds its longest line. The
// Rest title's focus ring shows for a keyboard user.
test.describe("the desktop when room is short", () => {
  test.use({ viewport: DESKTOP });

  test("the leave bar covers nothing on Lift and Rest, also with text at 200%", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signUp(page, "e2e-desktop-short");
    await followPlan(
      page,
      planOf("Invented short window", [
        { exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "60", rest: 60 },
      ]),
    );
    await page.route("**/api/v1/sync", (route) => route.abort());
    await page.getByRole("button", { name: "Start workout" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeVisible();

    const screens = [
      { width: 1150, height: 900 },
      { width: 1440, height: 600 },
      { width: 1150, height: 600 },
    ];
    const check = async (where: string) => {
      for (const size of screens) {
        await page.setViewportSize(size);
        for (const text of ["100%", "200%"]) {
          await page.evaluate(
            (value) => document.documentElement.style.setProperty("font-size", value, "important"),
            text,
          );
          await settle(page);
          const at = `${where} at ${size.width} × ${size.height}, text at ${text}`;
          expect(await overlappingText(page, "main"), at).toEqual([]);
          expect(await underLeaveButton(page), at).toEqual([]);
          expect(await textOverPlate(page), at).toEqual([]);
        }
      }
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await page.setViewportSize(DESKTOP);
    };

    // With room (1440 × 900, the pictures' size) the grid sits where the pictures have it.
    const top = (selector: string) =>
      page.locator(selector).evaluate((el) => el.getBoundingClientRect().top);
    await expect(page.getByText("Not synced yet")).toBeVisible();
    await settle(page);
    expect(Math.abs((await top(".lift__plate")) - 210)).toBeLessThanOrEqual(2);
    // 11 above the picture: − Set and + Set make the centred column 22 higher.
    expect(Math.abs((await top(".lift__name")) - 231)).toBeLessThanOrEqual(2);
    await check("Lift");
    await page.getByRole("button", { name: "Set done" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
    await settle(page);
    expect(Math.abs((await top(".rest__title")) - 196)).toBeLessThanOrEqual(2);
    expect(Math.abs((await top(".rest__reward")) - 250)).toBeLessThanOrEqual(2);
    await check("Rest");

    // The Rest title takes the focus for a moment (after a set is removed): its ring shows for
    // a keyboard user (spec §2.1), and stays hidden after a click.
    const ring = () =>
      page.locator(".rest__title").evaluate((el) => {
        (el as HTMLElement).focus();
        return getComputedStyle(el).outlineStyle;
      });
    await page.locator(".rest__clock").click();
    expect(await ring()).toBe("none");
    await page.keyboard.press("Shift+Tab");
    expect(await ring()).not.toBe("none");
  });
});

/**
 * Text drawn over the plate: words in `main` outside the plate whose glyph boxes meet the plate's
 * drawing. The words on the plate are text too, but a clock running into the iron hides the
 * plate even where it misses those words, and how far it runs depends on the device's font.
 */
function textOverPlate(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const drawing = document.querySelector("main .plate__drawing");
    if (!drawing) return ["no plate"];
    const plate = drawing.closest(".plate") ?? drawing;
    const p = drawing.getBoundingClientRect();
    const found: string[] = [];
    const walker = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const parent = node.parentElement;
      if (!text || !parent || plate.contains(parent)) continue;
      // Text for screen readers only (clipped to nothing) is not drawn.
      if (!parent.checkVisibility() || getComputedStyle(parent).clipPath !== "none") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const meets = Array.from(range.getClientRects()).some(
        (r) =>
          r.width > 1 &&
          r.height > 1 &&
          Math.min(p.right, r.right) - Math.max(p.left, r.left) > 0.5 &&
          Math.min(p.bottom, r.bottom) - Math.max(p.top, r.top) > 0.5,
      );
      if (meets) found.push(`"${text}" over the plate`);
    }
    return found;
  });
}

/**
 * What the leave button lies over: visible text, fields, buttons and pictures in `main` outside
 * the bar it sits in, by their words or their name.
 */
function underLeaveButton(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const leave = document.querySelector(".lift__leave");
    const bar = leave?.closest(".lift__top");
    if (!leave || !bar) return ["no leave button"];
    const l = leave.getBoundingClientRect();
    const meets = (r: DOMRect) =>
      Math.min(l.right, r.right) - Math.max(l.left, r.left) > 0.5 &&
      Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > 0.5;
    // Hidden text (a live region of 1 px) is not drawn, so the button covers none of it.
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== "hidden";
    };
    const found: string[] = [];
    const main = document.querySelector("main")!;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      if (!text || bar.contains(node) || !node.parentElement || !visible(node.parentElement)) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      if (Array.from(range.getClientRects()).some(meets)) found.push(`"${text}"`);
    }
    for (const el of main.querySelectorAll("input, button, a, svg, img, [role=img]")) {
      if (bar.contains(el) || el.contains(leave) || !visible(el)) continue;
      if (meets(el.getBoundingClientRect())) {
        found.push(el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName);
      }
    }
    return found;
  });
}

test.describe("reduced motion", () => {
  test.use({ viewport: PHONE, reducedMotion: "reduce" });

  test("no animation runs on Lift, Rest or Finish", async ({ page }) => {
    await signUp(page, "e2e-reduced-motion");
    await followPlan(
      page,
      planOf("Invented quiet day", [
        { exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "60", rest: 60 },
      ]),
    );
    await page.getByRole("button", { name: "Start workout" }).click();
    await expectLift(page);
    expect(await animationsWhileRewarding(page)).toBe(0);

    // The rest's reward (a block lands) and the clock: still nothing moves.
    await page.getByRole("button", { name: "Set done" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
    expect(await animationsWhileRewarding(page)).toBe(0);

    // Finish with the first workout's plate: it is drawn won, not landing.
    await page.getByRole("button", { name: "Skip rest" }).click();
    await page.getByRole("button", { name: "Set done" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Invented quiet day done" }),
    ).toBeVisible();
    await expect(page.getByRole("img", { name: "1 workout plate, won" })).toBeVisible();
    expect(await animationsWhileRewarding(page)).toBe(0);
  });
});

/**
 * The most animations seen in any frame over 1.2 s: longer than the 800 ms a landing may take
 * (spec §2.8) and the 1 s the screens keep it (`LANDING_MS` in RestField and FinishSummary), so
 * a reward that animated would be caught whenever it started. Read every frame, not once: an
 * animation that starts after a single look would slip by.
 */
function animationsWhileRewarding(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const end = performance.now() + 1200;
        let most = document.getAnimations().length;
        const look = () => {
          most = Math.max(most, document.getAnimations().length);
          if (performance.now() < end) requestAnimationFrame(look);
          else resolve(most);
        };
        requestAnimationFrame(look);
      }),
  );
}

// A lift done for the first time with no starting weight still warms up: the warm-up shows its
// reps and an empty weight, says it is the first time, and asks for the weight (spec §9.4).
test.describe("a first warm-up with no weight yet", () => {
  test.use({ viewport: PHONE });

  test("shows the warm-up and asks for its weight", async ({ page }) => {
    await signUp(page, "e2e-first-warmup");
    await followPlan(
      page,
      planOf("Invented first warm-up", [
        { exercise: "barbell_squat", sets: 2, reps: [5, 5], rest: 60, warmup: true },
      ]),
    );
    await page.getByRole("button", { name: "Start workout" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeVisible();

    await expect(page.getByText("Warm-up 1 of 1")).toBeVisible();
    await expect(page.getByText("First time for this lift")).toBeVisible();
    await expect(page.getByText("Type your warm-up weight.")).toBeVisible();
    await expectNoAxeViolations(page);

    await typeWeight(page, "20");
    await page.getByRole("button", { name: "Set done" }).click();
    await page.getByRole("button", { name: "Skip rest" }).click();
    // The first working set: no note, and still the first time.
    await expect(page.getByText("Set 1 of 2")).toBeVisible();
    await expect(page.getByText("Type your warm-up weight.")).toHaveCount(0);
  });
});
