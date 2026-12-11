import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { NAV_ITEMS } from "./navItems";
import { SignOutButton } from "./SignOut";

/** Desktop navigation (900 px and up): the dark sidebar from the approved workspace mockup. */
export function Sidebar() {
  const { t } = useTranslation();
  return (
    <nav className="sidebar on-dusk" aria-label={t("nav.label")}>
      <p className="sidebar__brand">{t("app.name")}</p>
      <ul className="sidebar__list">
        {NAV_ITEMS.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              className="sidebar__link"
              activeOptions={{ exact: item.to === "/" }}
            >
              {t(item.label)}
            </Link>
          </li>
        ))}
      </ul>
      <div className="sidebar__foot">
        <Link to="/settings" className="sidebar__link">
          {t("nav.settings")}
        </Link>
        <SignOutButton className="sidebar__link">{t("nav.sign_out")}</SignOutButton>
      </div>
    </nav>
  );
}
