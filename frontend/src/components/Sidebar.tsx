import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { NAV_ITEMS } from "./navItems";

/**
 * The menu from 900 px: the logo, the four places, and Settings at the foot (spec §2.3, §2.9).
 * The current place has a grey fill and its icon drawn solid. Signing out lives in Settings.
 */
export function Sidebar() {
  const { t } = useTranslation();
  return (
    <nav className="sidebar" aria-label={t("nav.label")}>
      <div className="sidebar__brand">
        <Logo size="menu" />
      </div>
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className="sidebar__link"
          activeOptions={{ exact: item.to === "/" }}
        >
          {({ isActive }) => (
            <>
              <Icon name={item.icon} filled={isActive} />
              {t(item.label)}
            </>
          )}
        </Link>
      ))}
      <Link to="/settings" className="sidebar__link sidebar__settings">
        {({ isActive }) => (
          <>
            <Icon name="settings" filled={isActive} />
            {t("nav.settings")}
          </>
        )}
      </Link>
    </nav>
  );
}
