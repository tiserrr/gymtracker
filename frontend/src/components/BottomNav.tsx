import { Link, useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "./Icon";
import { NAV_ITEMS } from "./navItems";
import { usePlanStays } from "./usePlanStays";

/**
 * The phone menu (under 900 px): a capsule floating 20 px from each side above the home
 * indicator, icon over label, the current place solid and bold (spec §2.3). The content fades
 * out behind it. It steps aside during a workout.
 */
export function BottomNav() {
  const { t } = useTranslation();
  const path = useLocation({ select: (location) => location.pathname });
  const planStays = usePlanStays();
  return (
    <div className="tab-bar">
      <div className="tab-bar__edge" aria-hidden="true" />
      <nav className="tab-bar__nav" aria-label={t("nav.label")}>
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            replace={item.to === "/plan" && planStays}
            className="tab-bar__link"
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
      </nav>
    </div>
  );
}
