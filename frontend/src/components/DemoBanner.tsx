import { useTranslation } from "react-i18next";

import { SignOutButton } from "./SignOut";

/**
 * Shown on every screen of a demo account, so nobody mistakes it for their own data: one quiet
 * line above the title and "Leave the demo", which signs out (spec §8). No coloured bar.
 */
export function DemoBanner() {
  const { t } = useTranslation();
  return (
    <aside className="demo-line" aria-label={t("demo_banner.label")}>
      <p className="demo-line__text">{t("demo_banner.text")}</p>
      <SignOutButton className="demo-line__leave">{t("demo_banner.leave")}</SignOutButton>
    </aside>
  );
}
