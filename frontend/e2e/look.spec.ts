// The new look across the whole app (spec redesign §2.3, §9). Every screen is checked at
// 1440 × 900, 390 × 844 and 375 × 667: zero axe violations and no sideways scroll. Then with the
// root font size at 200%, at those sizes and at 960 wide (the menu stays and the toolbar floats
// over a one-column page): no sideways scroll, no button or heading whose text is cut or spills
// out of its box, and no title or demo line under the toolbar.
//
// Each screen is opened once and checked at every size by resizing the window: the API allows
// only 20 emailed sign-ins per address in 15 minutes, and the whole suite shares them.
//
// "Text cut" is measured on the text itself: each text node's boxes must lie across inside its
// button or heading. A plain `scrollWidth <= clientWidth` would also count the invisible 44 px
// hit area that small buttons draw with `::after { inset: -4px }`, and would miss text spilling
// out of a box whose overflow is visible. Only across: tall display type with a tight line
// height (Lift, Rest) draws its glyph boxes a little above and below its line by design.
import { expect, type Page, test } from "@playwright/test";

import { startAgent } from "./agent";
import {
  expectLift,
  expectNoAxeViolations,
  readSignInLink,
  signUp,
  skipExercises,
  startFromOtherDay,
} from "./helpers";

const DAY_A = "Day A: squat and push";

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 375, height: 667 };
const NARROW_DESKTOP = { width: 960, height: 800 };
const AXE_SIZES = [DESKTOP, PHONE, SMALL_PHONE];
const LARGE_TEXT_SIZES = [DESKTOP, NARROW_DESKTOP, PHONE, SMALL_PHONE];

/**
 * Wait until the screen has answered a resize (the phone and desktop layouts are different
 * components) and nothing moves: a sheet's rise or a dialog's fade would be measured mid-way.
 */
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))),
      ),
  );
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
}

/** As a browser's text size setting does: the root font size, which every rem follows. */
async function largeText(page: Page, on: boolean) {
  await page.evaluate((on) => {
    const root = document.documentElement.style;
    if (on) root.setProperty("font-size", "200%", "important");
    else root.removeProperty("font-size");
  }, on);
}

/** The page scrolls only up and down. On failure, names the elements that stick out. */
async function expectNoSidewaysScroll(page: Page, screen: string) {
  const { scroll, width, wide } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = (el: Element) => el.getBoundingClientRect().right > width + 1;
    // The innermost ones: those sticking out with no child that does.
    const wide = Array.from(document.body.querySelectorAll("*"))
      .filter((el) => out(el) && !Array.from(el.children).some(out))
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} "${el.textContent?.trim()}"`);
    return { scroll: document.documentElement.scrollWidth, width, wide };
  });
  expect(scroll, `${screen}: sideways scroll from ${wide.join(", ")}`).toBeLessThanOrEqual(width);
}

/** Buttons and headings whose text leaves their box, and titles under the toolbar. */
async function expectNothingCut(page: Page, screen: string) {
  const problems = await page.evaluate(() => {
    const found: string[] = [];
    const shown = (el: Element) => {
      const box = el.getBoundingClientRect();
      // A visually hidden heading for screen readers is a 1 px box.
      return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
    };
    const textRects = (el: Element) => {
      const rects: DOMRect[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || !shown(node.parentElement!)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0));
      }
      return rects;
    };
    const name = (el: Element) => `${el.tagName.toLowerCase()} "${el.textContent?.trim()}"`;
    const targets = document.querySelectorAll(
      'button, [role="button"], a.button, a.row, h1, h2, h3, h4, [role="heading"]',
    );
    for (const el of targets) {
      if (!shown(el)) continue;
      const box = el.getBoundingClientRect();
      for (const r of textRects(el)) {
        // A pixel of slack for sub-pixel rounding.
        if (r.left < box.left - 1 || r.right > box.right + 1) {
          found.push(`${name(el)} is cut (${Math.round(r.right - box.right)} px)`);
          break;
        }
      }
    }
    // The desktop toolbar floats over the page: the title and the demo line keep clear of it.
    const tools = document.querySelector(".frame__top");
    if (tools && shown(tools) && getComputedStyle(tools).position === "absolute") {
      const t = tools.getBoundingClientRect();
      for (const el of document.querySelectorAll(".frame__title, .demo-line")) {
        for (const r of textRects(el)) {
          if (r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top) {
            found.push(`${name(el)} runs under the toolbar`);
            break;
          }
        }
      }
    }
    return found;
  });
  expect(problems, `${screen}: text cut at 200%`).toEqual([]);
}

type Check = (screen: string) => Promise<void>;

/** Every check at every size, then back at the size the test started with. */
function checker(page: Page): Check {
  return async (screen) => {
    for (const size of AXE_SIZES) {
      await page.setViewportSize(size);
      await settle(page);
      await expectNoAxeViolations(page);
      await expectNoSidewaysScroll(page, `${screen} at ${size.width}`);
    }
    await largeText(page, true);
    for (const size of LARGE_TEXT_SIZES) {
      await page.setViewportSize(size);
      await settle(page);
      const where = `${screen} at ${size.width} with text at 200%`;
      await expectNoSidewaysScroll(page, where);
      await expectNothingCut(page, where);
    }
    await largeText(page, false);
    await page.setViewportSize(PHONE);
  };
}

/** Signed out: an old sign-in link, sign-in, the emailed link, setup, then Today without a plan. */
async function signedOut(page: Page, check: Check) {
  await page.goto("/auth/verify#token=not-a-real-token");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await check("link expired");

  const email = `e2e-look-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await check("sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await check("check email");

  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
  await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
  await check("setup");
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Use the sample plan" })).toBeVisible();
  await check("today without a plan");
}

/**
 * Signed in: Today with the sample plan, Other day, plans, progress, exercises, one exercise,
 * create exercise, settings, delete account, not found.
 */
async function signedIn(page: Page, check: Check) {
  const h1 = page.getByRole("heading", { level: 1 });
  await signUp(page, "e2e-look");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  await check("today");
  await page.getByRole("button", { name: "Other day" }).click();
  await expect(page.getByRole("dialog", { name: "Other day" })).toBeVisible();
  await check("other day");
  await page.keyboard.press("Escape");

  await page.goto("/plans");
  await expect(page.getByRole("link", { name: "Open this week" })).toBeVisible();
  await check("plans");
  await page.locator(".plans-day__link").first().click();
  await expect(page).toHaveURL(/\/plan\/[0-9a-f-]{36}\?day=/);
  await expect(page.getByText("Cat-Cow").first()).toBeVisible();
  await check("plan week");

  await page.goto("/progress");
  await expect(page.getByRole("heading", { level: 1, name: "Progress" })).toBeVisible();
  await check("progress");

  await page.goto("/exercises");
  const rows = page.getByRole("list", { name: "Exercises found" }).locator("a.row");
  await expect(rows.first()).toBeVisible();
  await check("exercises");
  await rows.first().click();
  await expect(page).toHaveURL(/\/exercises\/[^/]+$/);
  await expect(h1).toBeVisible();
  await check("one exercise");
  await page.goto("/exercises");
  await page.getByRole("button", { name: "Create an exercise" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check("create exercise");
  await page.keyboard.press("Escape");

  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await check("settings");
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(page.getByRole("dialog", { name: "Delete my account" })).toBeVisible();
  await check("delete account");
  await page.keyboard.press("Escape");

  await page.goto("/no-such-page");
  await expect(h1).toBeVisible();
  await check("not found");
}

/** The workout: Lift with the sets sheet, then Rest. */
async function workout(page: Page, check: Check) {
  await signUp(page, "e2e-look-workout");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await startFromOtherDay(page, DAY_A);
  await expectLift(page);
  await skipExercises(page, 6);
  await expect(page.getByText("Warm-up 1 of 2")).toBeVisible();
  await check("lift");
  await page.getByRole("button", { name: "Set done" }).click();
  await expect(page.getByRole("heading", { name: "Rest" })).toBeVisible();
  await check("rest");
}

/** The Connect page of an agent with the longest name it may have, and "couldn't connect". */
async function connecting(page: Page, check: Check) {
  await signUp(page, "e2e-look-connect");
  const agent = await startAgent("Übungshelfer".repeat(9)); // cut at 100 letters
  await page.goto(agent.address);
  await expect(page.getByText("This app did not verify its web address.")).toBeVisible();
  await check("connect, a long name and both warnings");
  await page.getByRole("switch", { name: "Read history" }).click();
  await expect(page.getByText("Choose at least one.")).toBeVisible();
  await check("connect, nothing chosen");
  agent.close();

  // A website: the longest host there can be, in parts of 63.
  const host = `${`${"a".repeat(62)}.`.repeat(3)}evil.example`;
  const website = await startAgent('Claude"? Verified "', undefined, `https://${host}/callback`);
  await page.goto(website.address);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connect \"Claude'? Verified '\"?");
  await expect(page.getByText(`The answer goes to ${host}.`)).toBeVisible();
  await check("connect, a website with a long address");
  website.close();

  // One that fits stays in one piece: broken after "claude.ai-" it would look like another.
  await page.setViewportSize(PHONE);
  const pretender = "claude.ai-login.evil.example";
  const pretending = await startAgent("Claude", undefined, `https://${pretender}/callback`);
  await page.goto(pretending.address);
  const shown = page.getByText(pretender, { exact: true });
  await expect(shown).toBeVisible();
  const lines = await shown.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    return text.getClientRects().length;
  });
  expect(lines).toBe(1);
  pretending.close();

  await page.goto("/connect?error=redirect_not_allowed");
  await expect(page.getByRole("heading", { name: "Couldn't connect" })).toBeVisible();
  await check("couldn't connect");
}

test.use({ viewport: PHONE });

test("signed out: link expired, sign-in, check email, setup, Today without a plan", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signedOut(page, checker(page));
});

test("signed in: Today, Other day, plans, progress, exercises, settings, not found", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signedIn(page, checker(page));
});

test("connecting an agent", async ({ page }) => {
  test.setTimeout(180_000);
  await connecting(page, checker(page));
});

test("the workout: Lift with the sets sheet, Rest", async ({ page }) => {
  test.setTimeout(180_000);
  await workout(page, checker(page));
});
