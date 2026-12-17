import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";

interface CheckEmailProps {
  email: string;
  onUseAnother: () => void;
}

/** The same message for every address: it never says whether an account exists. */
export function CheckEmail({ email, onUseAnother }: CheckEmailProps) {
  const { t } = useTranslation();
  return (
    <section className="auth__section" aria-labelledby="check-email-heading">
      <h2 id="check-email-heading" className="auth__heading" tabIndex={-1}>
        {t("check_email.heading")}
      </h2>
      <p>{t("check_email.body", { email })}</p>
      <p className="mute">{t("check_email.spam")}</p>
      <Button variant="secondary" onClick={onUseAnother}>
        {t("check_email.again")}
      </Button>
    </section>
  );
}
