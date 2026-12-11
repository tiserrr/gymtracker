import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { AuthLayout } from "../auth/AuthLayout";

// Heading and text pairs, in reading order. The wording matches docs/privacy/dpia.md (reviewed
// in stage 1 Task 21); every statement must stay true of the code and the hosting.
const SECTIONS = [
  ["privacy.stored_heading", "privacy.stored"],
  ["privacy.why_heading", "privacy.why"],
  ["privacy.basis_heading", "privacy.basis"],
  ["privacy.retention_heading", "privacy.retention"],
  ["privacy.audit_heading", "privacy.audit"],
  ["privacy.hosting_heading", "privacy.hosting"],
  ["privacy.rights_heading", "privacy.rights"],
] as const;

/**
 * The privacy notice (spec §11): what is stored, why, the lawful basis, retention, where it is
 * hosted and how to export or delete. Public, so it can be read before signing up.
 */
export function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <AuthLayout title={t("privacy.heading")} lead={t("privacy.intro")}>
      {SECTIONS.map(([heading, body]) => (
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
