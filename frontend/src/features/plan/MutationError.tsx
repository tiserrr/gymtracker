// A change that was not saved, or not known to be, with a way to get the latest plan. Reading the
// plan also finds out what became of the change (see usePlanMutation).
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { planQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";

export function MutationError() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { plan } = usePlan();
  const { error, dismissError } = usePlanNotes();
  if (!error) return null;
  return (
    <div className="plan-error" role="alert">
      <p>{error}</p>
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
    </div>
  );
}
