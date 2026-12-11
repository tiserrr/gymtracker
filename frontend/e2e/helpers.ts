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
  // A fresh address every run: the dev database keeps users between runs.
  const email = `${prefix}-${Date.now()}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  // The link names the dev server; open its path on this test's own server (the cookie is the
  // same for every localhost port).
  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole("checkbox", { name: /I accept the terms/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/$/);
  return email;
}
