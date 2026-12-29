// The Agents pages with a real agent: what it did stands there in words, what is taken away is
// refused from its next call, and after disconnecting it has nothing left. Then the states that no
// approved picture shows, with axe, at 390 and 1440. The pictures: `all-screens.spec.ts`.
import { mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { startAgent, type Tokens } from "./agent";
import { expectStillAndAccessible, signUp } from "./helpers";

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } };
/** With SHOTS_DIR set, a picture of every state is written there. */
const DIR = process.env.SHOTS_DIR;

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
    await page.screenshot({ path: `${DIR}/state-${name}-${size}.png`, fullPage: true });
  }
}

/** Lets an agent in with everything it asks for; returns it with its tokens. */
async function connect(page: Page, name: string) {
  const agent = await startAgent(name);
  await page.goto(agent.address);
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await page.waitForTimeout(800); // Allow counts once the question has been in view (`useInView`)
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const code = (await agent.answer).get("code")!;
  const tokens = (await (await agent.exchange(code)).json()) as Tokens;
  return { agent, tokens, use: agent.use.bind(null, tokens.access_token) };
}

test("what an agent did, fewer permissions, and disconnecting", async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page, "agents");
  await page.getByRole("button", { name: "Use the sample plan" }).click();
  await expect(page.getByRole("button", { name: "Other day" })).toBeVisible();
  const { agent, tokens, use } = await connect(page, "Training helper");

  const read = await use("get_plan");
  expect(read.failed, read.text).toBe(false);
  const { plan_id, revision_id, document } = JSON.parse(read.text!) as {
    plan_id: string;
    revision_id: string;
    document: { workouts: { id: string }[] };
  };
  const [first] = document.workouts;
  const changed = await use("change_plan", {
    plan_id,
    base_revision_id: revision_id,
    ops: [{ op: "update", id: first!.id, fields: { notes: "Take the stairs" } }],
    reason: "You asked for a note",
  });
  expect(changed.failed, changed.text).toBe(false);

  // On the phone from Settings, on a computer from the menu.
  await page.setViewportSize(SIZES.phone);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Agents 1 connected" }).click();
  await expect(page.getByRole("link", { name: /^Training helper Address not verified/ })).toBeVisible();
  await expect(page.getByText("Training helper read your plan")).toBeVisible();
  await check(page, "agents");
  await page.goto("/");
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("link", { name: /^Training helper changed/ }).click();
  await expect(page).toHaveURL(new RegExp(`/plan/${plan_id}/history$`));
  await page.goBack();

  // Fewer permissions count from the next call.
  await page.getByRole("link", { name: /^Training helper Address not verified/ }).click();
  await page.getByRole("button", { name: "Change permissions" }).click();
  const sheet = page.getByRole("dialog", { name: "What Training helper may do" });
  await check(page, "permissions");
  await sheet.getByRole("switch", { name: "Edit plans" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  const refused = await use("change_plan", { plan_id, base_revision_id: revision_id, ops: [], reason: "x" });
  expect(refused.failed).toBe(true);
  expect((await use("get_plan")).failed).toBe(false);
  await page.getByRole("button", { name: "Change permissions" }).click();
  await expect(sheet.getByRole("switch", { name: "Edit plans" })).toHaveAttribute("aria-disabled", "true");
  await check(page, "permissions-taken-away");
  await sheet.getByRole("switch", { name: "Read history" }).click();
  await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();
  await check(page, "permissions-none");
  await page.keyboard.press("Escape");

  // Disconnected: neither the token it has nor a new one lets it in. What it did stays.
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Training helper is disconnected.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "How to connect" })).toBeVisible();
  expect((await use("get_plan")).status).toBe(401);
  expect((await agent.refresh(tokens.refresh_token)).status).toBe(400);
  await expect(page.getByRole("link", { name: /^Training helper changed/ })).toBeVisible();
  await check(page, "disconnected-with-activity");
  agent.close();
});

test("the address is copied, or selected where the browser refuses", async ({ page, context }) => {
  await signUp(page, "agents-copy");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/agents");
  await page.getByRole("button", { name: "Copy the address" }).click();
  await expect(page.getByText("Address copied.")).toBeAttached();
  const address = `${test.info().project.use.baseURL}/mcp`;
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
  });
  await page.getByRole("button", { name: "Copied", exact: true }).click();
  await expect(page.getByText(/^Your browser did not allow copying/)).toBeVisible();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(address);
  await check(page, "copy-refused");
});

test("the states without a picture", async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page, "agents-states");
  // The longest name there can be, in letters of every kind.
  const { agent } = await connect(page, "Übungshelfer<b>".repeat(9));
  await page.goto("/agents");
  await expect(page.getByText("Not used yet")).toBeVisible();
  await expect(page.getByText(/^Nothing yet\./)).toBeVisible();
  await check(page, "nothing-done-long-name");
  await page.getByRole("link", { name: "See the steps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "How to connect" })).toBeVisible();
  await check(page, "steps");
  await page.goto("/agents");
  await page.getByRole("link", { name: /^Übungshelfer/ }).click();
  await expect(page.getByRole("heading", { name: "What it may do" })).toBeVisible();
  await check(page, "one-long-name");
  await page.getByRole("button", { name: "Disconnect" }).click();
  await check(page, "disconnect-long-name");
  const sideways = () =>
    page.getByRole("alertdialog").evaluate((box) =>
      [box, ...box.querySelectorAll("*")].some((part) => part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0),
    );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(sideways).toBe(false);
  agent.close();

  await page.goto("/agents/activity");
  await expect(page.getByText(/^Nothing yet\./)).toBeVisible();
  await check(page, "all-activity-empty");
  await page.goto("/agents/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("heading", { name: "This agent is not connected" })).toBeVisible();
  await check(page, "not-connected");

  const line = (n: number, more: object = {}) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    at: new Date(Date.now() - n * 5 * 3_600_000).toISOString(),
    connection_id: "00000000-0000-4000-8000-000000000000",
    agent: null,
    tools: ["change_plan"],
    calls: 1,
    error_code: null,
    made_something: false,
    change: null,
    workout: null,
    ...more,
  });
  const lines = [
    line(0, { error_code: "missing_permission" }),
    line(1, { error_code: "invalid_plan" }),
    line(2, { made_something: true }),
    line(3, { tools: ["log_workout"], made_something: true }),
    line(4, { tools: ["log_workout"] }),
    line(5, { tools: ["create_exercise"], calls: 3 }),
    line(6, { tools: ["get_plan", "get_workout_history", "get_exercise_progress", "get_profile"], calls: 240 }),
    line(7, { tools: ["search_exercises"] }),
  ];
  await page.route("**/api/v1/agents/activity?*", (route) =>
    route.fulfill({ json: { lines, more: "older" } }),
  );
  await page.goto("/agents/activity");
  await expect(page.getByText("Unnamed app tried to change your plan").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Show earlier" })).toBeVisible();
  await check(page, "all-activity");

  await page.route("**/api/v1/agents/**", (route) => route.abort());
  await page.goto("/agents");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 20_000 });
  await check(page, "no-answer");
});

test("the demo says why it cannot connect", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await page.goto("/agents");
  await expect(page.getByText(/^Agents can't connect to the demo\./)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await check(page, "demo");
});
