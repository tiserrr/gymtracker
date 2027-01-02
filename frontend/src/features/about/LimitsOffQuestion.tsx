// "Turn off Pain and limits?": asked wherever it can be turned off, as turning it off deletes.
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Sheet } from "../../components/Sheet";

interface LimitsOffQuestionProps {
  /** `off_delete` if something is known to be written there; `off_empty` is true either way. */
  words: "off_delete" | "off_empty";
  busy: boolean;
  failed: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function LimitsOffQuestion({ words, busy, failed, onConfirm, onClose }: LimitsOffQuestionProps) {
  const { t } = useTranslation();
  return (
    <Sheet
      title={t(`about.${words}.title`)}
      role="alertdialog"
      cancel
      largeTitle
      onClose={() => !busy && onClose()}
    >
      <p className="confirm__body about__question">{t(`about.${words}.body`)}</p>
      {failed && (
        <p className="about__failed" role="alert">
          {t("settings.consent_failed")}
        </p>
      )}
      <Button variant="danger" block busy={busy} onClick={onConfirm}>
        {t(`about.${words}.confirm`)}
      </Button>
    </Sheet>
  );
}
