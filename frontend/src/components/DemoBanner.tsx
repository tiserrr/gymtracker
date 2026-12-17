import { useTranslation } from "react-i18next";

import { SignOutButton } from "./SignOut";

/** Shown on every screen of a demo account, so nobody mistakes it for their own data. */
export function DemoBanner() {
  const { t } = useTranslation();
  return (
    <aside className="demo-banner" aria-label={t("demo_banner.label")}>
      <p>{t("demo_banner.text")}</p>
      <SignOutButton variant="secondary">{t("demo_banner.leave")}</SignOutButton>
    </aside>
  );
}
