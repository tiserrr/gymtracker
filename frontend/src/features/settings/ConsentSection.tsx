// Consent to pain scores (health data, spec §11): given here or at setup, withdrawn here.
// Withdrawing deletes every pain score, so it asks first and says so; "Keep" is the default.
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Me } from "../../api/client";
import { giveHealthConsent, withdrawHealthConsent } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Row } from "../../components/Row";
import { Switch } from "../../components/Switch";
import { SettingsGroup } from "./SettingsGroup";

/** `children`: more rows of the group, under pain scores. */
export function ConsentSection({ me, children }: { me: Me; children?: ReactNode }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const give = useMutation({ mutationFn: giveHealthConsent });
  const withdraw = useMutation({
    mutationFn: withdrawHealthConsent,
    onSuccess: () => setAsking(false),
  });
  const failed = give.isError || withdraw.isError;

  const turn = (on: boolean) => {
    if (give.isPending || withdraw.isPending) return;
    if (on) give.mutate();
    else setAsking(true);
  };

  return (
    <SettingsGroup heading={t("settings.consent_heading")}>
      {me.is_demo ? (
        <Row title={t("settings.consent_label")} detail={t("settings.consent_demo")} />
      ) : (
        <Switch
          label={t("settings.consent_label")}
          hint={t("settings.consent_hint")}
          checked={me.health_consent}
          onChange={turn}
        />
      )}
      {failed && (
        <p className="form-field__error settings__error" role="alert">
          {t("settings.consent_failed")}
        </p>
      )}
      {children}
      {asking && (
        <Dialog
          role="alertdialog"
          labelledBy="withdraw-question"
          onClose={() => !withdraw.isPending && setAsking(false)}
        >
          <h2 id="withdraw-question" className="t-3">
            {t("settings.withdraw_question")}
          </h2>
          <p className="confirm__body">{t("settings.withdraw_warning")}</p>
          {/* Keep comes first, so it has the focus; only a delete is filled red (spec §8). */}
          <div className="confirm__actions">
            <Button onClick={() => setAsking(false)}>{t("settings.withdraw_keep")}</Button>
            <Button
              variant="danger-filled"
              busy={withdraw.isPending}
              onClick={() => withdraw.mutate()}
            >
              {t("settings.withdraw_confirm")}
            </Button>
          </div>
        </Dialog>
      )}
    </SettingsGroup>
  );
}
