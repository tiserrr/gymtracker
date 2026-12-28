import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";

interface CheckEmailProps {
  email: string;
  /** An agent waits in this browser, so only a link opened here can finish connecting it. */
  connecting: boolean;
  onUseAnother: () => void;
}

/**
 * The same message for every address: it never says whether an account exists. Its heading
 * takes the focus, so a screen reader hears that the form was sent.
 */
export function CheckEmail({ email, connecting, onUseAnother }: CheckEmailProps) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h1 ref={heading} className="auth__title t-large" tabIndex={-1}>
        {t("check_email.heading")}
      </h1>
      <p className="auth__message">{t("check_email.body", { email })}</p>
      {connecting && <p className="auth__message">{t("check_email.connecting")}</p>}
      <p className="auth__hint">{t("check_email.spam")}</p>
      <Button variant="secondary" block onClick={onUseAnother}>
        {t("check_email.again")}
      </Button>
    </>
  );
}
