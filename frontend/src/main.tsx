import "./styles/tokens.css";
import "./styles/base.css";
import "./i18n";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { getQueryClient } from "./api/client";
import { App } from "./App";
import { createAppRouter } from "./router";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root element");
}

const queryClient = getQueryClient();
const router = createAppRouter(queryClient);

createRoot(root).render(
  <StrictMode>
    <App router={router} queryClient={queryClient} />
  </StrictMode>,
);
