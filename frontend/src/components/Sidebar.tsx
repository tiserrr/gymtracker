import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { providersQuery } from "../api/queries";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { NAV_ITEMS } from "./navItems";
import { usePlanStays } from "./usePlanStays";

/**
 * The menu from 900 px: the logo, the four places, Agents where they are switched on, and Settings at the foot (spec §2.3, §2.9).
 * The current place has a grey fill and its icon drawn solid. Signing out lives in Settings.
 */
export function Sidebar() {
  const { t } = useTranslation();
  const path = useLocation({ select: (location) => location.pathname });
  const agents = useQuery(providersQuery).data?.agents;
  const planStays = usePlanStays();
  return (
    <nav className="sidebar" aria-label={t("nav.label")}>
      <div className="sidebar__brand">
        <Logo size="menu" />
      </div>
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          replace={item.to === "/plan" && planStays}
          className="sidebar__link"
          activeOptions={{ exact: item.to === "/" }}
          aria-current={path === item.also ? "page" : undefined}
        >
          {({ isActive }) => (
            <>
              <Icon name={item.icon} filled={isActive || path === item.also} />
              {t(item.label)}
            </>
          )}
        </Link>
      ))}
      {agents && (
        <Link to="/agents" className="sidebar__link">
          {({ isActive }) => (
            <>
              <Icon name="agents" filled={isActive} />
              {t("nav.agents")}
            </>
          )}
        </Link>
      )}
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
