// Shared e2e helpers: axe scans, sign-in links from Mailpit, and a fresh signed-in user.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

const MAILPIT = "http://localhost:8025";

export async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** The newest sign-in link sent to `to`, polling Mailpit's HTTP API until it arrives. */
export async function readSignInLink(page: Page, to: string): Promise<string> {
  let link = "";
  await expect
    .poll(
      async () => {
        const search = await page.request.get(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        );
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        if (messages.length === 0) return "";
        const message = await page.request.get(`${MAILPIT}/api/v1/message/${messages[0]!.ID}`);
        const { Text } = (await message.json()) as { Text: string };
        link = /https?:\/\/\S+\/auth\/verify#token=\S+/.exec(Text)?.[0] ?? "";
        return link;
      },
      { timeout: 15_000 },
    )
    .not.toBe("");
  return link;
}

/** A brand-new user, signed in by email link, with the terms accepted: lands on Today. */
export async function signUp(page: Page, prefix: string): Promise<string> {
  // A fresh address every run: the dev database keeps users between runs, and tests that share
  // a prefix may start in the same millisecond.
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  // The link names the dev server; open its path on this test's own server (the cookie is the
  // same for every localhost port).
  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
  // Signing in also opens the device's storage, which the built app's service worker may be
  // busy filling on its first visit: allow it more than the usual 5 s.
  await expect(page).toHaveURL(/\/onboarding$/, { timeout: 15_000 });
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/$/);
  return email;
}

/**
 * Start a workout of the plan by name, whatever day the test runs on: Other day lists the whole
 * week (a row's name is the workout's name and its state), and choosing a row starts it.
 */
export async function startFromOtherDay(page: Page, workout: string) {
  await page.getByRole("button", { name: "Other day" }).click();
  const sheet = page.getByRole("dialog", { name: "Other day" });
  await sheet.getByRole("button", { name: new RegExp(`^${workout}`) }).click();
  await expect(page).toHaveURL(/\/workout\/[0-9a-f-]{36}$/);
}

/** The Lift screen is showing: its one main button. */
export async function expectLift(page: Page) {
  await expect(page.getByRole("button", { name: "Set done" })).toBeVisible();
}

/**
 * Skips the exercise on screen `count` times through All sets, then closes it. Until plan 2
 * Task 10 brings the new All sets, its changes sit under "Change this exercise".
 */
export async function skipExercises(page: Page, count: number) {
  await page.getByRole("button", { name: "All sets" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  for (let i = 0; i < count; i++) {
    const change = sheet.locator("details.workout__change");
    if (!(await change.evaluate((d: HTMLDetailsElement) => d.open))) {
      await sheet.getByText("Change this exercise").click();
    }
    await sheet.getByRole("button", { name: "Skip exercise" }).click();
  }
  await sheet.getByRole("button", { name: "Close" }).click();
}
