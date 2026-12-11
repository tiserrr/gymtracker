import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { signOut } from "../api/queries";
import { Button } from "./Button";

/** Shown on every screen of a demo account, so nobody mistakes it for their own data. */
export function DemoBanner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <aside className="demo-banner" aria-label={t("demo_banner.label")}>
      <p>{t("demo_banner.text")}</p>
      <Button
        variant="quiet"
        onClick={async () => {
          await signOut();
          await navigate({ to: "/sign-in" });
        }}
      >
        {t("demo_banner.leave")}
      </Button>
    </aside>
  );
}
