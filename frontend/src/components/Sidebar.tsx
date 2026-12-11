import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { signOut } from "../api/queries";
import { NAV_ITEMS } from "./navItems";

/** Desktop navigation (900 px and up): the dark sidebar from the approved workspace mockup. */
export function Sidebar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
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
        <button
          type="button"
          className="sidebar__link"
          onClick={async () => {
            await signOut();
            await navigate({ to: "/sign-in" });
          }}
        >
          {t("nav.sign_out")}
        </button>
      </div>
    </nav>
  );
}
