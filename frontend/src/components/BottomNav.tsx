import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "./Icon";
import { NAV_ITEMS } from "./navItems";

/**
 * The phone menu (under 900 px): a capsule floating 20 px from each side above the home
 * indicator, icon over label, the current place solid and bold (spec §2.3). The content fades
 * out behind it. It steps aside during a workout.
 */
export function BottomNav() {
  const { t } = useTranslation();
  return (
    <div className="tab-bar">
      <div className="tab-bar__edge" aria-hidden="true" />
      <nav className="tab-bar__nav" aria-label={t("nav.label")}>
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className="tab-bar__link"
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
      </nav>
    </div>
  );
}
