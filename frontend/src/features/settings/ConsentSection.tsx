// Consent to pain scores (health data, spec §11): given here or at onboarding, withdrawn here.
// Withdrawing deletes every pain score, so it asks first and says so; "Keep" is the default.
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { Me } from "../../api/client";
import { giveHealthConsent, withdrawHealthConsent } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";

export function ConsentSection({ me }: { me: Me }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const give = useMutation({ mutationFn: giveHealthConsent });
  const withdraw = useMutation({
    mutationFn: withdrawHealthConsent,
    onSuccess: () => setAsking(false),
  });
  const failed = give.isError || withdraw.isError;

  return (
    <section className="settings__section" aria-labelledby="consent-heading">
      <h2 id="consent-heading" className="section-title">
        {t("settings.consent_heading")}
      </h2>
      <p>{me.health_consent ? t("settings.consent_on") : t("settings.consent_off")}</p>
      {me.is_demo ? (
        <p className="mute">{t("settings.consent_demo")}</p>
      ) : me.health_consent ? (
        <Button onClick={() => setAsking(true)}>{t("settings.consent_withdraw")}</Button>
      ) : (
        <Button busy={give.isPending} onClick={() => give.mutate()}>
          {t("settings.consent_give")}
        </Button>
      )}
      {failed && (
        <p className="form-field__error" role="alert">
          {t("settings.consent_failed")}
        </p>
      )}
      {asking && (
        <Dialog
          role="alertdialog"
          labelledBy="withdraw-question"
          onClose={() => !withdraw.isPending && setAsking(false)}
        >
          <h2 id="withdraw-question" className="section-title">
            {t("settings.withdraw_question")}
          </h2>
          <p className="warning-box">{t("settings.withdraw_warning")}</p>
          <div className="settings__actions">
            <Button variant="primary" onClick={() => setAsking(false)}>
              {t("settings.withdraw_keep")}
            </Button>
            <Button busy={withdraw.isPending} onClick={() => withdraw.mutate()}>
              {t("settings.withdraw_confirm")}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
