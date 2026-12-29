// End-to-end tests: a real API (uvicorn against the dev database, mail to the dev Mailpit) and
// the Vite dev server in front of it. `make e2e` starts the database and Mailpit first.
// They run on their own ports (API 8100, web 5180) so a running `make dev` is not disturbed,
// and each run starts fresh servers (the API's rate limits live in memory).
// offline.spec.ts needs the service worker, which only a build has: it runs against
// `vite preview` of an e2e build on port 5181 (same API). look.spec.ts and all-screens.spec.ts run last, on their own.
// Two checkouts tested at once need their own ports and database each: the GT_E2E_*_PORT
// variables move them, and the numbers above are only the defaults.
import { defineConfig, devices } from "@playwright/test";

const API_PORT = Number(process.env.GT_E2E_API_PORT ?? 8100);
const WEB_PORT = Number(process.env.GT_E2E_WEB_PORT ?? 5180);
const PREVIEW_PORT = Number(process.env.GT_E2E_PREVIEW_PORT ?? 5181);
const DB_PORT = Number(process.env.GT_E2E_DB_PORT ?? 5432);
const SMTP_PORT = Number(process.env.GT_E2E_SMTP_PORT ?? 1025);

// Throwaway local-only values, as in the Makefile's DEV_ENV; mail goes to Mailpit.
const apiEnv = [
  "GT_ENVIRONMENT=dev",
  `GT_DATABASE_URL=postgresql://gymtracker_app:dev@localhost:${DB_PORT}/gymtracker`,
  `GT_DATABASE_OWNER_URL=postgresql://gymtracker:dev@localhost:${DB_PORT}/gymtracker`,
  `GT_PUBLIC_URL=http://localhost:${WEB_PORT}`,
  "GT_SECRET_KEY=dev-only-not-a-secret",
  // The run makes ~15 sign-ups from one IP and CI retries once: the production limit (20 per
  // 15 minutes) would turn a retry into a 429 that hides the real failure.
  "GT_EMAIL_PER_IP_LIMIT=1000",
  // And more demos than the 5 an hour of production.
  "GT_DEMO_PER_IP_LIMIT=1000",
  // And registers about 20 agents, where production allows 10 an hour.
  "GT_REGISTER_AGENT_PER_IP_LIMIT=1000",
  // Off in production until stage 2 is finished; its pages are tested all the same.
  "GT_AGENTS_ENABLED=true",
  "GT_EMAIL_BACKEND=smtp",
  "GT_SMTP_HOST=localhost",
  `GT_SMTP_PORT=${SMTP_PORT}`,
  "GT_SMTP_STARTTLS=false",
  "GT_SMTP_FROM_ADDRESS=gymtracker@example.org",
].join(" ");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI runners are slower and shared: give every wait more time (the same assertions, only a
  // longer deadline) and run fewer tests at once.
  workers: process.env.CI ? 2 : undefined,
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: /(offline|look|all-screens)\.spec\.ts/,
    },
    {
      name: "offline",
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${PREVIEW_PORT}` },
      testMatch: /offline\.spec\.ts/,
    },
    // Every screen at every size with axe keeps the processor busy: it runs after the others,
    // so their timing is not disturbed.
    {
      name: "look",
      use: { ...devices["Desktop Chrome"] },
      testMatch: /(look|all-screens)\.spec\.ts/,
      dependencies: ["chromium", "offline"],
    },
  ],
  webServer: [
    {
      command:
        // Migrate, then load the committed exercise sample offline, so a fresh CI database has
        // the same library as a laptop (the specs search and open exercises by name).
        `cd ../backend && env ${apiEnv} uv run alembic upgrade head && ` +
        `env ${apiEnv} uv run python -m gymtracker.exercises.seed ` +
        `--dataset tests/data/free-exercise-sample.json && ` +
        `env ${apiEnv} uv run uvicorn gymtracker.main:create_app --factory --port ${API_PORT}`,
      url: `http://localhost:${API_PORT}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --mode e2e --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command:
        `pnpm exec vite build --mode e2e --outDir dist-e2e --emptyOutDir && ` +
        `pnpm exec vite preview --mode e2e --outDir dist-e2e --port ${PREVIEW_PORT} --strictPort`,
      url: `http://localhost:${PREVIEW_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
