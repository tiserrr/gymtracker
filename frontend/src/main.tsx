// Golos Text is only the plate lettering (spec §2.2): weight 600, Latin and Cyrillic.
import "@fontsource/golos-text/latin-600.css";
import "@fontsource/golos-text/cyrillic-600.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/materials.css";
import "./styles/shell.css";
import "./styles/account.css";
import "./styles/agents.css";
import "./styles/about.css";
import "./styles/exercises.css";
import "./styles/today.css";
import "./styles/workout.css";
import "./styles/plan.css";
import "./styles/charts.css";
import "./styles/progress.css";
import "./i18n";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { getQueryClient } from "./api/client";
import { App } from "./App";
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

// Sets logged offline are sent whenever the network allows.
startBackgroundSync();
createRoot(root).render(
  <StrictMode>
    <App router={router} queryClient={queryClient} />
  </StrictMode>,
);
