import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

// The API runs on :8000 in development (`make dev`) and on :8100 for the e2e tests
// (GT_E2E_API_PORT moves that one, as in playwright.config.ts).
const API_BY_MODE: Record<string, string> = {
  development: "http://localhost:8000",
  e2e: `http://localhost:${process.env.GT_E2E_API_PORT ?? 8100}`,
};

// Installable, and opens without signal (spec §9.3): a service worker precaches the app shell
// (HTML, JS, CSS, the self-hosted fonts and icons) and answers every page address with
// index.html. It never caches the API, media or what agents call: those always go to the network,
// and the workout data a user needs offline lives in IndexedDB (src/offline/).
const pwa = VitePWA({
  registerType: "autoUpdate",
  // Registered in main.tsx (production builds only), not by an injected inline script.
  injectRegister: false,
  manifest: {
    name: "GymTracker",
    short_name: "GymTracker",
    description: "Plan and log strength training.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: "#F6F6F7",
    background_color: "#F6F6F7",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  },
  workbox: {
    globPatterns: ["**/*.{html,js,css,woff2,png,svg,ico,webmanifest}"],
    navigateFallback: "/index.html",
    // Not pages of the app: the API, the exercise pictures and what agents call.
    navigateFallbackDenylist: [/^\/api\//, /^\/media\//, /^\/mcp(\/|\?|$)/, /^\/\.well-known\//],
    // No runtime caching at all: nothing from the API is ever stored by the service worker.
    runtimeCaching: [],
    cleanupOutdatedCaches: true,
    // Take the page the worker was installed from, so a first visit is served by it too. For
    // autoUpdate the plugin sets this (and skipWaiting) only when it injects the registration,
    // which main.tsx does instead. skipWaiting stays off on purpose: with it, an update would
    // reload the page in the middle of a workout; without it, the claim only ever applies to a
    // first install.
    clientsClaim: true,
  },
});

// The browser only ever talks to Vite, which forwards the API and what people's agents call, as Caddy
// does in production. The MCP server checks that it is called by our public address, so these keep
// the `Host` that was asked for; with the short form Vite would send the API's own.
function forwarded(mode: string) {
  const target = API_BY_MODE[mode] ?? API_BY_MODE.development!;
  const asAsked = { target, changeOrigin: false };
  return { "/api": target, "^/mcp(\\?|$)": asAsked, "^/\\.well-known/oauth-": asAsked };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), pwa],
  server: {
    port: 5173,
    proxy: forwarded(mode),
  },
  // `vite preview` (the built app, for the offline e2e test) forwards the same way.
  preview: { proxy: forwarded(mode) },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    // Playwright owns e2e/*.spec.ts; Vitest runs only the unit and component tests.
    include: ["src/**/*.test.{ts,tsx}"],
    // Measured only when asked (`pnpm test --coverage`, which `make check` does). The floors are
    // the totals when they were introduced, rounded down: they stop coverage from sliding back.
    coverage: {
      provider: "v8",
      include: ["src/**"],
      exclude: ["src/api/schema.d.ts", "src/main.tsx", "src/**/*.test.{ts,tsx}", "src/test/**", "src/test-setup.ts"],
      thresholds: {
        lines: 62,
        branches: 48,
        // Rule modules that must stay at 100% are listed here, one entry per file, e.g.
        // "src/training/week.ts": { lines: 100, branches: 100 },
        "src/features/plan/planWeek.ts": { lines: 100, branches: 100 },
        "src/features/today/weekLine.ts": { lines: 100, branches: 100 },
        "src/features/today/offlineToday.ts": { lines: 100, branches: 100 },
        "src/offline/upgrade.ts": { lines: 100, branches: 100 },
        "src/lib/plates.ts": { lines: 100, branches: 100 },
        "src/lib/bests.ts": { lines: 100, branches: 100 },
        "src/features/progress/pastWorkout.ts": { lines: 100, branches: 100 },
        "src/features/progress/monthSeen.ts": { lines: 100, branches: 100 },
        "src/features/workout/rewards.ts": { lines: 100, branches: 100 },
        "src/components/photoCrops.ts": { lines: 100, branches: 100 },
        "src/components/charts/dates.ts": { lines: 100, branches: 100 },
        "src/components/charts/layout.ts": { lines: 100, branches: 100 },
        "src/components/charts/useChartScale.ts": { lines: 100, branches: 100 },
        "src/lib/sound/recipes.ts": { lines: 100, branches: 100 },
        "src/lib/sound/settings.ts": { lines: 100, branches: 100 },
        "src/lib/sound/player.ts": { lines: 100, branches: 100 },
      },
    },
  },
}));
