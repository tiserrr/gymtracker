import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";


// Heading and text pairs, in reading order. The wording matches docs/privacy/dpia.md (reviewed
// in stage 1 Task 21 and stage 2 Task 12); every statement must stay true of the code and the hosting.
const SECTIONS = [
  ["privacy.stored_heading", "privacy.stored"],
  ["privacy.why_heading", "privacy.why"],
  ["privacy.basis_heading", "privacy.basis"],
  ["privacy.agents_heading", "privacy.agents"],
  ["privacy.agents_kept_heading", "privacy.agents_kept"],
  ["privacy.about_heading", "privacy.about"],
  ["privacy.retention_heading", "privacy.retention"],
  ["privacy.audit_heading", "privacy.audit"],
  ["privacy.hosting_heading", "privacy.hosting"],
  ["privacy.rights_heading", "privacy.rights"],
] as const;

/**
 * The privacy notice (spec §11): what is stored, why, the lawful basis, retention, where it is
 * hosted and how to export or delete. Public, so it can be read before signing up. One column,
 * at most 680 wide, the title and Title 3 headings (spec §8).
 */
export function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <main className="privacy">
      <h1 className="t-large">{t("privacy.heading")}</h1>
      <p className="privacy__lead">{t("privacy.intro")}</p>
      {SECTIONS.map(([heading, body]) => (
        <section key={heading} className="privacy__section">
          <h2 className="t-3">{t(heading)}</h2>
          <p>{t(body)}</p>
        </section>
      ))}
      <p className="privacy__back">
        <Link to="/" className="auth__link">
          {t("privacy.back")}
        </Link>
      </p>
    </main>
  );
}
