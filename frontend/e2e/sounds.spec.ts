// Sounds (spec redesign §4.5): the choices belong to the device and are kept after a reload,
// and so is the switch on Rest, which Sounds shows as "Muted on Rest". The screen passes axe at
// 1440 and at 390 wide.
import { expect, type Page, test } from "@playwright/test";

import { expectStillAndAccessible, followPlan, planOf, signUp } from "./helpers";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

test.use({ viewport: PHONE });

function stored(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("gt.sounds") ?? "null") as unknown);
}

test("sound choices are kept after a reload, the switch on Rest too", async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page, "e2e-sounds");
  await page.goto("/settings/sounds");
  await expect(page.getByRole("heading", { level: 1, name: "Sounds" })).toBeVisible();
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size);
    await expectStillAndAccessible(page);
  }

  const bells = page.getByRole("button", { name: /^Soft bells/ });
  const volume = page.getByRole("slider", { name: "Volume" });
  const ticks = page.getByRole("switch", { name: "Last 3 seconds of rest" });
  await bells.click();
  await volume.fill("40");
  await ticks.click();
  await expect(ticks).toHaveAttribute("aria-checked", "false");

  await page.reload();
  await expect(bells).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("button", { name: /^Gym metal/ })).not.toHaveAttribute(
    "aria-current",
  );
  await expect(volume).toHaveValue("40");
  await expect(ticks).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("switch", { name: "Plate won, workout done" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(await stored(page)).toMatchObject({
    style: "bells",
    volume: 0.4,
    on: { set: true, tick: false, go: true, win: true },
    muted: false,
  });

  // The switch on Rest silences everything, and stays off after a reload.
  await followPlan(
    page,
    planOf("Invented short day", [
      { exercise: "barbell_squat", sets: 2, reps: [5, 5], kg: "60", rest: 90 },
    ]),
  );
  await page.getByRole("button", { name: "Start workout" }).click();
  await page.getByRole("button", { name: "Set done" }).click();
  const sound = page.getByRole("switch", { name: "Sound" });
  await expect(sound).toHaveAttribute("aria-checked", "true");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  await expect(sound).toHaveAttribute("aria-checked", "false");
  expect(await stored(page)).toMatchObject({ style: "bells", volume: 0.4, muted: true });

  // Sounds shows that mute, muted, and turning it off there unmutes Rest (R2-14).
  const workout = page.url();
  await page.goto("/settings/sounds");
  const mutedRow = page.getByRole("switch", { name: "Muted on Rest" });
  await expect(mutedRow).toHaveAttribute("aria-checked", "true");
  await expectStillAndAccessible(page);
  await mutedRow.click();
  await expect(mutedRow).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(mutedRow).toHaveAttribute("aria-checked", "false");
  expect(await stored(page)).toMatchObject({ style: "bells", volume: 0.4, muted: false });

  await page.goto(workout);
  await expect(page.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  await expect(sound).toHaveAttribute("aria-checked", "true");
});
