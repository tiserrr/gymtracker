// About you with a real agent: what it saves stands on the page, a clash shows both texts, and
// nothing of it is kept on the device. Then each state, with axe, at 390 and 1440. The pictures:
// `all-screens.spec.ts`.
import { mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { connect } from "./agent";
import { expectStillAndAccessible, signUp } from "./helpers";

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } };
/** With SHOTS_DIR set, a picture of every state is written there. */
const DIR = process.env.SHOTS_DIR;
const WRIST = "The right wrist gets sore in long planks.";

/** Accessible and no wider than its window, on a phone and on a computer. */
async function check(page: Page, name: string) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    await page.setViewportSize(viewport);
    await page.waitForLoadState("networkidle");
    // The app answers the new width in the next frames, and an open dialog then rises anew.
    await page.waitForTimeout(150);
    await expectStillAndAccessible(page);
    const wider = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(wider, `${name}, ${size}: sideways scroll, px`).toBeLessThanOrEqual(0);
    if (!DIR) continue;
    mkdirSync(DIR, { recursive: true });
    await page.screenshot({ path: `${DIR}/state-about-${name}-${size}.png`, fullPage: true });
  }
  await page.setViewportSize(SIZES.phone);
}

/** Everything the app has put on this device, as one text. */
const keptOnTheDevice = (page: Page) =>
  page.evaluate(async () => {
    const kept: unknown[] = [{ ...localStorage }, { ...sessionStorage }];
    const wait = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)));
    for (const { name } of await indexedDB.databases()) {
      const db = await wait(indexedDB.open(name!));
      for (const store of Array.from(db.objectStoreNames)) {
        kept.push(await wait(db.transaction(store).objectStore(store).getAll()));
      }
      db.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        kept.push(request.url, await (await cache.match(request))!.text());
      }
    }
    return JSON.stringify(kept);
  });

test("an agent's answers, a clash, and Pain and limits", async ({ page }) => {
  test.setTimeout(120_000);
  const addresses: string[] = [];
  page.on("request", (request) => addresses.push(decodeURIComponent(request.url()).replaceAll("+", " ")));
  await page.setViewportSize(SIZES.phone);
  await signUp(page, "about");
  const { use: ask } = await connect(page, "Training helper");
  const remember = async (topic: string, text: string) => {
    const profile = await ask("get_profile");
    expect(profile.failed, profile.text).toBe(false);
    const { about_you } = JSON.parse(profile.text!) as { about_you: { topic: string; version: string }[] };
    const version = about_you.find((answer) => answer.topic === topic)?.version ?? "none";
    const saved = await ask("update_about_you", { answers: [{ topic, text, version }] });
    expect(saved.failed, saved.text).toBe(false);
  };

  // Empty at first, and Pain and limits off.
  await page.goto("/settings");
  await page.getByRole("link", { name: "About you" }).click();
  await expect(page.getByText(/^Ask your agent to create a program\./)).toBeVisible();
  const turn = page.getByRole("switch", { name: "Keep pain and limits" });
  await expect(turn).not.toBeChecked();
  // The whole row is the switch: at least 44 high.
  expect((await turn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await check(page, "empty");
  await turn.click();
  await expect(page.getByRole("button", { name: /^Does anything hurt/ })).toBeVisible();
  await check(page, "limits-empty");

  // The agent writes: the ways in say so, and the page marks it as new until it is left.
  await remember("goal", "Get stronger.");
  await remember("limits", WRIST);
  await page.goto("/settings");
  await page.getByRole("link", { name: "About you Updated by Training helper" }).click();
  await expect(page.getByRole("button", { name: /^Goal Get stronger\. New Training helper, today/ })).toBeVisible();
  await check(page, "new");
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await expect(page.getByRole("link", { name: "About you", exact: true })).toBeVisible();

  // The agent writes while the person has the answer open: both texts, and the person says which.
  await page.getByRole("link", { name: "About you", exact: true }).click();
  await page.getByRole("button", { name: /^Goal/ }).click();
  const sheet = page.getByRole("dialog");
  await remember("goal", "Get stronger, and do ten pull-ups by summer.");
  await sheet.getByRole("textbox").fill("Squat 100 kg.");
  await check(page, "change");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("alert")).toHaveText(/^Training helper changed this while you were writing\./);
  await check(page, "clash");
  await sheet.getByRole("button", { name: "Save mine" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Goal Squat 100 kg\. You, today/ })).toBeVisible();

  // Saving without a connection keeps what was typed.
  await page.route("**/api/v1/me/about", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: /^Experience/ }).click();
  await sheet.getByRole("textbox").fill("Two years, on and off.");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("alert")).toHaveText(/What you typed is still here\.$/);
  await expect(sheet.getByRole("textbox")).toHaveValue("Two years, on and off.");
  await check(page, "save-failed");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.unrouteAll();

  const kept = await keptOnTheDevice(page);
  expect(kept).not.toContain(WRIST);
  expect(kept).not.toContain("Squat 100 kg.");
  // And nothing that was written has been part of an address, where a server would log it.
  for (const written of [WRIST, "Squat 100 kg.", "Two years, on and off."]) {
    expect(addresses.filter((address) => address.includes(written))).toEqual([]);
  }

  // Agents has a section for it too.
  await page.goto("/agents");
  await page.getByRole("link", { name: "See what they know" }).click();
  await expect(page).toHaveURL(/\/settings\/about$/);

  // Turning Pain and limits off deletes what is there, after a question.
  await turn.click();
  await expect(page.getByRole("alertdialog", { name: "Delete pain and limits?" })).toBeVisible();
  await check(page, "off");
  await page.getByRole("button", { name: "Turn off and delete" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(turn).not.toBeChecked();
  await expect(page.getByText(WRIST)).toHaveCount(0);

  // Without a connection there is nothing to show.
  await page.route("**/api/v1/me/about", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 20_000 });
  await check(page, "no-connection");
});

test("the demo has invented answers, and keeps no health data", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await page.goto("/settings/about");
  await expect(page.getByText("Likes rowing. No burpees.")).toBeVisible();
  await expect(page.getByText("The demo keeps no health data, so this cannot be turned on here.")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
  await check(page, "demo");
});
