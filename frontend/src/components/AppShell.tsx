import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { meQuery } from "../api/queries";
import { useSyncStatus } from "../offline/useSyncStatus";
import { BottomNav } from "./BottomNav";
import { DemoBanner } from "./DemoBanner";
import { Notices } from "./Notices";
import { Sidebar } from "./Sidebar";

/**
 * The frame around every signed-in screen (spec §2.3; styles in `styles/shell.css`). Both menus
 * are rendered and CSS shows one: the floating tab bar under 900 px, the sidebar from 900 px (a
 * hidden one is `display: none`, so screen readers and the keyboard only ever meet the visible
 * one). The skip link comes first, so it is the first focus stop.
 */
export function AppShell() {
  const { t } = useTranslation();
  const { data: me } = useQuery(meQuery);
  const { unsaved } = useSyncStatus();
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t("nav.skip")}
      </a>
      <Sidebar />
      <div className="shell__content">
        {unsaved && (
          // Said on every screen while a workout's change is held in memory only. The quiet line of
          // the demo, with the words the workout uses.
          <p className="demo-line" role="alert">
            {t("sync.unsaved")}
          </p>
        )}
        {me?.is_demo && <DemoBanner />}
        <main id="main" className="shell__main" tabIndex={-1}>
          <Outlet />
        </main>
        <BottomNav />
      </div>
      <Notices />
    </div>
  );
}
