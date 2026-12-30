// Sign in with an emailed link read from Mailpit, accept the terms, land on Today.
// Every screen on the way must pass an axe scan with zero violations.
import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { expectNoAxeViolations, readSignInLink, signUp } from "./helpers";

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

  await page.getByRole("radio", { name: "lb" }).click();
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/$/);
  // A new account's Today: its title is only there once the figures have answered.
  await expect(
    page.getByRole("heading", { level: 1, name: "Your first plate is waiting" }),
  ).toBeVisible();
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

test("Download my data saves one file with the person's own data", async ({ page }) => {
  const email = await signUp(page, "e2e-export");
  await page.goto("/settings");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my data" }).click(),
  ]);

  expect(file.suggestedFilename()).toBe("gymtracker-export.json");
  const saved = JSON.parse(await readFile(await file.path(), "utf-8")) as { user: { email: string } };
  expect(saved.user.email).toBe(email);
});
