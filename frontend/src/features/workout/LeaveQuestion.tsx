// The question before leaving a workout with changes this phone could not store (useLeaving).
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import type { Leaving } from "./useLeaving";

export function LeaveQuestion({ leaving }: { leaving: Leaving }) {
  const { t } = useTranslation();
  if (!leaving.asking) return null;
  return (
    // Stay comes first, so it has the focus; Escape means Stay.
    <Dialog role="alertdialog" labelledBy="leave-question" onClose={leaving.stay}>
      <h2 id="leave-question" className="section-title">
        {t("leave_unsaved.title")}
      </h2>
      <p>{t("leave_unsaved.body")}</p>
      <div className="workout__actions">
        <Button variant="primary" onClick={leaving.stay}>
          {t("leave_unsaved.stay")}
        </Button>
        <Button variant="danger" onClick={leaving.leaveAnyway}>
          {t("leave_unsaved.leave")}
        </Button>
      </div>
    </Dialog>
  );
}
