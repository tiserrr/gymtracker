// A change that was not saved, with a way to get the latest plan. Or one of which that is not known,
// with a way to ask now: the app does so by itself too (see usePlanMutation).
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { planQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";

export function MutationError() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { plan } = usePlan();
  const { error, dismissError, unsure } = usePlanNotes();
  if (!error) return null;
  return (
    <div className="plan-error" role="alert">
      <p>{error}</p>
      {unsure ? (
        <CheckNow />
      ) : (
        <Button
          variant="primary" // the secondary fill is the box's own grey
          size="small"
          onClick={() => {
            dismissError();
            void client.invalidateQueries({ queryKey: planQuery(plan.id).queryKey });
          }}
        >
          {t("plan.reload")}
        </Button>
      )}
    </div>
  );
}

/** Asks now, and says when that found nothing out. With an answer it goes, with the sentence. */
function CheckNow() {
  const { t } = useTranslation();
  const { checkNow } = usePlanNotes();
  const [now, setNow] = useState<"idle" | "checking" | "no_answer">("idle");
  return (
    <>
      {now === "no_answer" && <p>{t("plan.still_unknown")}</p>}
      <Button
        variant="primary"
        size="small"
        busy={now === "checking"}
        onClick={() => {
          setNow("checking");
          void checkNow().then(() => setNow("no_answer"));
        }}
      >
        {t("plan.check_now")}
      </Button>
    </>
  );
}
