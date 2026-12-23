// The week of a plan: the workspace on a wide screen (1100 px and up), the editor below. Both
// edit the same cached plan through one usePlanMutation, so changes queue in one place.
// /plan/$planId shows the plan named; /plan the followed one, else the list.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { planQuery, plansQuery } from "../../api/queries";
import { ErrorState } from "../../components/ErrorState";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Loading } from "../placeholders/Page";
import { PlanProvider, useExercises, useUnits } from "./planContext";
import { PlanEditor } from "./PlanEditor";
import { PlanList } from "./PlanList";
import { PlanWorkspace } from "./PlanWorkspace";
import { Unreachable } from "./Unreachable";
import { usePlanMutation } from "./usePlanMutation";

export const WORKSPACE_QUERY = "(min-width: 1100px)";

/** No title yet: what comes is the plan's name or "Plans", and neither should replace a guess. */
function WeekLoading() {
  const { t } = useTranslation();
  return (
    <div className="frame">
      <h1 className="visually-hidden">{t("nav.plan")}</h1>
      <Loading />
    </div>
  );
}

export function PlanHome() {
  const plans = useQuery(plansQuery);
  // Following or creating from the list shown here must not swap the list away under the person.
  const [stay, setStay] = useState(false);
  if (!plans.data) {
    return plans.isError || plans.fetchStatus === "paused" ? (
      <Unreachable error={plans.error} onRetry={() => void plans.refetch()} />
    ) : (
      <WeekLoading />
    );
  }
  const followed = plans.data.find((plan) => plan.is_active);
  if (followed && !stay) return <Week key={followed.id} planId={followed.id} />;
  return <PlanList onActing={() => setStay(true)} />;
}

export function PlanScreen() {
  const { planId } = useParams({ strict: false }) as { planId: string };
  return <Week key={planId} planId={planId} />;
}

function Week({ planId }: { planId: string }) {
  const { t } = useTranslation();
  const plan = useQuery(planQuery(planId));
  const { change, undo, error, dismissError } = usePlanMutation(planId);
  const units = useUnits();
  const { nameOf, exerciseOf } = useExercises(plan.data?.document);
  const wide = useMediaQuery(WORKSPACE_QUERY);
  // The server still answers for a deleted plan (its history is kept), so for one that is not
  // followed the list says whether it is gone.
  const list = useQuery({ ...plansQuery, enabled: plan.data?.is_active === false });
  const deleted =
    plan.data?.is_active === false &&
    list.isFetchedAfterMount &&
    !list.isFetching &&
    list.isSuccess &&
    !list.data.some((other) => other.id === planId);

  if (deleted || (plan.isError && !plan.data)) {
    return (
      <div className="route-message">
        <ErrorState
          headingLevel={1}
          body={t("plan.load_failed")}
          onRetry={deleted ? undefined : () => void plan.refetch()}
          action={
            <Link to="/plans" className="button button--secondary button--regular">
              {t("plan.all_plans")}
            </Link>
          }
        />
      </div>
    );
  }
  if (!plan.data) return <WeekLoading />;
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
