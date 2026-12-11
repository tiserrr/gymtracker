// End-to-end tests: a real API (uvicorn against the dev database, mail to the dev Mailpit) and
// the Vite dev server in front of it. `make e2e` starts the database and Mailpit first.
// They run on their own ports (API 8100, web 5180) so a running `make dev` is not disturbed,
// and each run starts fresh servers (the API's rate limits live in memory).
import { defineConfig, devices } from "@playwright/test";

const API_PORT = 8100;
const WEB_PORT = 5180;

// Throwaway local-only values, as in the Makefile's DEV_ENV; mail goes to Mailpit.
const apiEnv = [
  "GT_ENVIRONMENT=dev",
  "GT_DATABASE_URL=postgresql://gymtracker_app:dev@localhost:5432/gymtracker",
  "GT_DATABASE_OWNER_URL=postgresql://gymtracker:dev@localhost:5432/gymtracker",
  `GT_PUBLIC_URL=http://localhost:${WEB_PORT}`,
  "GT_SECRET_KEY=dev-only-not-a-secret",
  "GT_EMAIL_BACKEND=smtp",
  "GT_SMTP_HOST=localhost",
  "GT_SMTP_PORT=1025",
  "GT_SMTP_STARTTLS=false",
  "GT_SMTP_FROM_ADDRESS=gymtracker@example.org",
].join(" ");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command:
        `cd ../backend && env ${apiEnv} uv run alembic upgrade head && ` +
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
  ],
});
