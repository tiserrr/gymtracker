import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { meQuery } from "../api/queries";
import { BottomNav } from "./BottomNav";
import { DemoBanner } from "./DemoBanner";
import { Sidebar } from "./Sidebar";

/**
 * The frame around every signed-in screen. Both navigations are rendered and CSS shows one:
 * the bottom bar under 900 px, the sidebar from 900 px (a hidden one is `display: none`, so
 * screen readers and the keyboard only ever meet the visible one).
 */
export function AppShell() {
  const { t } = useTranslation();
  const { data: me } = useQuery(meQuery);
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t("nav.skip")}
      </a>
      <Sidebar />
      <div className="shell__content">
        {me?.is_demo && <DemoBanner />}
        <main id="main" className="shell__main" tabIndex={-1}>
          <Outlet />
        </main>
        <BottomNav />
      </div>
    </div>
  );
}
