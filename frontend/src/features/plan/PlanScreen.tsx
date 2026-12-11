// /plan/$planId: the plan workspace on a wide screen (1100 px and up), the phone editor below.
// Both edit the same cached plan through one usePlanMutation, so changes queue in one place.
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { planQuery } from "../../api/queries";
import { ErrorState } from "../../components/ErrorState";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { PlanProvider, useExercises, useUnits } from "./planContext";
import { PlanEditor } from "./PlanEditor";
import { PlanWorkspace } from "./PlanWorkspace";
import { usePlanMutation } from "./usePlanMutation";

export const WORKSPACE_QUERY = "(min-width: 1100px)";

export function PlanScreen() {
  const { t } = useTranslation();
  const { planId } = useParams({ strict: false }) as { planId: string };
  const plan = useQuery(planQuery(planId));
  const { change, undo, error, dismissError } = usePlanMutation(planId);
  const units = useUnits();
  const { nameOf, exerciseOf } = useExercises(plan.data?.document);
  const wide = useMediaQuery(WORKSPACE_QUERY);

  if (plan.isError && !plan.data) {
    return (
      <div className="route-message">
        <ErrorState headingLevel={1} body={t("plan.load_failed")} onRetry={() => void plan.refetch()} />
      </div>
    );
  }
  if (!plan.data) {
    return (
      <p className="route-message mute" role="status">
        {t("app.loading")}
      </p>
    );
  }
  return (
    <PlanProvider value={{ plan: plan.data, change, undo, units, nameOf, exerciseOf }}>
      {wide ? (
        <PlanWorkspace error={error} onDismissError={dismissError} />
      ) : (
        <PlanEditor error={error} onDismissError={dismissError} />
      )}
    </PlanProvider>
  );
}
