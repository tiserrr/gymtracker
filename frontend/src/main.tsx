import "./styles/tokens.css";
import "./styles/base.css";
import "./i18n";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { getQueryClient } from "./api/client";
import { App } from "./App";
import { migrateLegacyWorkouts } from "./features/workout/workoutStore";
import { startBackgroundSync } from "./offline/sync";
import { createAppRouter } from "./router";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root element");
}

const queryClient = getQueryClient();
const router = createAppRouter(queryClient);

// The service worker that lets the app open without signal (vite.config.ts). Only in builds:
// in development it would serve stale code.
if (import.meta.env.PROD) {
  void import("virtual:pwa-register").then(({ registerSW }) => registerSW({ immediate: true }));
}

// Workouts saved by the previous version move into IndexedDB before any screen reads them;
// then sets logged offline are sent whenever the network allows.
void migrateLegacyWorkouts()
  .catch(() => undefined)
  .finally(() => {
    startBackgroundSync();
    createRoot(root).render(
      <StrictMode>
        <App router={router} queryClient={queryClient} />
      </StrictMode>,
    );
  });
