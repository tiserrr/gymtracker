// Sign in with an emailed link read from Mailpit, accept the terms, land on Today.
// Every screen on the way must pass an axe scan with zero violations.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const MAILPIT = "http://localhost:8025";

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** The newest sign-in link sent to `to`, polling Mailpit's HTTP API until it arrives. */
async function readSignInLink(page: Page, to: string): Promise<string> {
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

test("sign in by email, accept the terms, reach Today", async ({ page }) => {
  // A fresh address every run: the dev database keeps users between runs.
  const email = `e2e-${Date.now()}@example.test`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.goto(await readSignInLink(page, email));
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole("radio", { name: "lb" }).check();
  await page.getByRole("checkbox", { name: /I accept the terms/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
  await expectNoAxeViolations(page);

  // The choices were saved: units came back as lb.
  const me = await page.request.get("/api/v1/auth/me");
  expect(((await me.json()) as { settings: { units: string } }).settings.units).toBe("lb");
});

test("the link cannot be used twice", async ({ page }) => {
  const email = `e2e-twice-${Date.now()}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = await readSignInLink(page, email);

  await page.goto(link);
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.context().clearCookies();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
});
