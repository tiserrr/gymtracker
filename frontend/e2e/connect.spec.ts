// Connecting an agent, the whole way: it opens GymTracker in the browser, the person signs in and
// answers, and the agent swaps the code for tokens. How the page looks: `all-screens.spec.ts` and
// `look.spec.ts`.
import { expect, type Page, test } from "@playwright/test";

import { type Agent, startAgent, type Tokens } from "./agent";
import { readSignInLink, signUp } from "./helpers";

const REQUEST = /\/connect\?request=[0-9a-f-]{36}$/;
const question = (page: Page) =>
  page.getByRole("heading", { level: 1, name: 'Connect "Training helper"?' });
/** Allow counts only once the question has been in view for a moment (`useInView`). */
async function allow(page: Page) {
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
}

let agent: Agent;
test.afterEach(() => agent.close());

async function askForLink(page: Page): Promise<string> {
  const email = `connect-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).press("Enter");
  const heading = page.getByRole("heading", { name: "Check your email" });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS("outline-style", "none");
  await expect(page.getByText("Open the link in this browser to finish connecting.")).toBeVisible();
  return readSignInLink(page, email);
}

test("signed out, new here: sign in by email, the terms, allow less, and the agent has its token", async ({
  page,
  context,
}) => {
  agent = await startAgent();
  // Its id must not reach the server before it is somebody's: it would lie in the request log.
  const asked: string[] = [];
  context.on("request", (request) => {
    if (request.url().includes("/oauth/requests/")) asked.push(request.method());
  });

  await page.goto(agent.address);
  await expect(page).toHaveURL(/\/sign-in$/);
  const link = await askForLink(page);

  const tab = await context.newPage(); // as an email program opens it
  await tab.goto(link);
  await expect(tab.getByRole("heading", { name: "Before you start" })).toBeVisible();
  expect(asked).toEqual([]);
  await tab.getByRole("switch", { name: /I accept the terms/ }).click();
  await tab.getByRole("button", { name: "Continue" }).click();

  await expect(question(tab)).toBeVisible();
  await expect(tab).toHaveURL(REQUEST);
  await tab.getByRole("switch", { name: "Log workouts" }).click();
  await allow(tab);

  await expect(tab.getByRole("heading", { name: "Back at the agent" })).toBeVisible();
  const answer = await agent.answer;
  expect(answer.get("state")).toBe("state-of-the-agent");
  expect(answer.get("iss")).toBe(test.info().project.use.baseURL);
  const tokens = await agent.exchange(answer.get("code")!);
  expect(tokens.status).toBe(200);
  const { scope, access_token } = (await tokens.json()) as Tokens;
  expect(scope).toBe("history:read plans:write");

  // Without the token the MCP server says where to sign in; with it, how to behave.
  const site = test.info().project.use.baseURL!;
  const about = `${site}/.well-known/oauth-protected-resource/mcp`;
  const refused = await agent.hello();
  expect(refused.status).toBe(401);
  expect(refused.headers.get("www-authenticate")).toContain(`resource_metadata="${about}"`);
  expect(((await (await fetch(about)).json()) as { resource: string }).resource).toBe(`${site}/mcp`);
  const welcome = await agent.hello(access_token);
  expect(welcome.status).toBe(200);
  expect(await welcome.text()).toContain("user_text");

  // Answered, and forgotten here: the app opens as always, and the address has nothing to ask.
  await tab.goto("/");
  await expect(tab.getByRole("heading", { level: 1, name: "Your first plate is waiting" })).toBeVisible();
  await tab.goBack();
  await tab.goBack();
  await tab.reload();
  await expect(tab.getByRole("heading", { name: "You already answered this" })).toBeVisible();
});

test("the emailed link opened in another browser says where to go", async ({ page, browser }) => {
  agent = await startAgent();
  await page.goto(agent.address);
  const link = await askForLink(page);

  const other = await browser.newContext();
  const there = await other.newPage();
  await there.goto(link);
  await expect(there.getByRole("heading", { name: "Go back to the first browser" })).toBeVisible();
  await there.getByRole("link", { name: "Go to Today" }).click();
  await expect(there.getByRole("heading", { name: "Before you start" })).toBeVisible();
  await other.close();
});

test("signed in: don't allow, and the agent is told", async ({ page }) => {
  await signUp(page, "connect-no");
  // It forgets to ask for reading, which editing needs: the person sees that switch too.
  agent = await startAgent("Training helper", "plans:write");
  await page.goto(agent.address);
  await expect(question(page)).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(2);
  await expect(page.getByRole("switch", { name: "Read history" })).toBeChecked();
  await page.getByRole("button", { name: "Don't allow" }).click();

  const answer = await agent.answer;
  expect(answer.get("error")).toBe("access_denied");
  expect(answer.has("code")).toBe(false);
});

test("an address the agent did not register is never followed", async ({ page }) => {
  agent = await startAgent();
  const trap = new URL(agent.address, "http://localhost");
  trap.searchParams.set("redirect_uri", "https://evil.example/callback");
  await page.goto(trap.pathname + trap.search);
  await expect(page).toHaveURL(/\/connect\?error=redirect_not_allowed$/);
  await expect(page.getByText(/^The app asked us to send you to an address/)).toBeVisible();
  // Its heading has the focus, for screen readers, and shows no outline: nothing to operate.
  const heading = page.getByRole("heading", { name: "Couldn't connect" });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeFocused();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveCSS("outline-style", "solid");
});
