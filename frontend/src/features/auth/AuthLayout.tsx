import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Sheet } from "../../components/Sheet";

interface AuthLayoutProps {
  title: string;
  lead?: string;
  children: ReactNode;
}

/**
 * The frame for the signed-out screens and onboarding. On the phone it is the app's own shape:
 * the dusk field says where you are, the sheet holds the one thing to do. From 900 px the field
 * becomes the left half and the sheet the right, so desktop reads as a workspace, not a
 * stretched phone.
 */
export function AuthLayout({ title, lead, children }: AuthLayoutProps) {
  const { t } = useTranslation();
  return (
    <div className="auth">
      <header className="field on-dusk auth__field">
        <div className="field__top">
          <Link to="/sign-in" className="field__brand auth__brand">
            {t("app.name")}
          </Link>
        </div>
        <div className="auth__words">
          <h1 className="field__title">{title}</h1>
          {lead && <p className="field__lead">{lead}</p>}
        </div>
      </header>
      <Sheet as="main" className="auth__sheet">
        <div className="auth__panel">{children}</div>
      </Sheet>
    </div>
  );
}
