import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { NAV_ITEMS } from "./navItems";

/** Phone navigation (under 900 px): Today, Plan, Progress, Rehab. */
export function BottomNav() {
  const { t } = useTranslation();
  return (
    <nav className="bottom-nav" aria-label={t("nav.label")}>
      {NAV_ITEMS.filter((item) => item.phone).map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className="bottom-nav__link"
          activeOptions={{ exact: item.to === "/" }}
        >
          {t(item.label)}
        </Link>
      ))}
    </nav>
  );
}
