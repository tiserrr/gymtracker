// The question before leaving a workout with changes this phone could not store: they are in
// memory only, so leaving loses them. One place for every way out inside the app (Done, Leave
// workout, a link, the browser's Back): it stands in the router's way. First it tries to save once
// more, and asks only if that fails. Changes that are saved but not sent need no question: the
// queue sends them later.
import { useBlocker } from "@tanstack/react-router";
import { type RefObject, useCallback } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { clearUnsaved } from "../../offline/unsaved";
import { inTime } from "./inTime";
import type { WorkoutState } from "./workoutMachine";
import { savedForLeaving } from "./workoutStore";

export function LeaveQuestion({ latest }: { latest: RefObject<WorkoutState> }) {
  const { t } = useTranslation();
  const shouldBlockFn = useCallback(
    async () => !(await inTime(savedForLeaving(latest.current))),
    [latest],
  );
  const leaving = useBlocker({ shouldBlockFn, enableBeforeUnload: false, withResolver: true });
  if (leaving.status !== "blocked") return null;

  const leave = () => {
    clearUnsaved(latest.current.sessionId); // given up knowingly
    leaving.proceed();
  };
  return (
    // Stay comes first, so it has the focus; Escape means Stay.
    <Dialog role="alertdialog" labelledBy="leave-question" onClose={leaving.reset}>
      <h2 id="leave-question" className="section-title">
        {t("leave_unsaved.title")}
      </h2>
      <p>{t("leave_unsaved.body")}</p>
      <div className="workout__actions">
        <Button variant="primary" onClick={leaving.reset}>
          {t("leave_unsaved.stay")}
        </Button>
        <Button variant="danger" onClick={leave}>
          {t("leave_unsaved.leave")}
        </Button>
      </div>
    </Dialog>
  );
}
