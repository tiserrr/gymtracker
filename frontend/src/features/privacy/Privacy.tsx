import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { AuthLayout } from "../auth/AuthLayout";

/** The short privacy notice (spec §11). The full version lands with the privacy docs. */
export function Privacy() {
  const { t } = useTranslation();
  const sections = [
    ["privacy.stored_heading", "privacy.stored"],
    ["privacy.why_heading", "privacy.why"],
    ["privacy.rights_heading", "privacy.rights"],
  ] as const;
  return (
    <AuthLayout title={t("privacy.heading")}>
      {sections.map(([heading, body]) => (
        <section key={heading} className="auth__section">
          <h2 className="auth__subheading">{t(heading)}</h2>
          <p>{t(body)}</p>
        </section>
      ))}
      <p>
        <Link to="/" className="auth__link">
          {t("privacy.back")}
        </Link>
      </p>
    </AuthLayout>
  );
}
