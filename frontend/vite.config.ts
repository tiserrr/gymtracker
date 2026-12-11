import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The API runs on :8000 in development (`make dev`) and on :8100 for the e2e tests.
const API_BY_MODE: Record<string, string> = {
  development: "http://localhost:8000",
  e2e: "http://localhost:8100",
};

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    port: 5173,
    // The browser only ever talks to Vite, which forwards /api.
    proxy: { "/api": API_BY_MODE[mode] ?? API_BY_MODE.development! },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    // Playwright owns e2e/*.spec.ts; Vitest runs only the unit and component tests.
    include: ["src/**/*.test.{ts,tsx}"],
  },
}));
