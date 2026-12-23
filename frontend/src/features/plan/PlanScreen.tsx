// The week of a plan: the workspace on a wide screen (1100 px and up), the phone's page below. Both
// edit the same cached plan through one usePlanMutation, so changes queue in one place.
// /plan/$planId shows the plan named; /plan the followed one, else it goes on to /plans.
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { planQuery, plansQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Loading } from "../placeholders/Page";
import { PlanProvider, useExercises, useUnits } from "./planContext";
import { PhoneWeek } from "./PhoneWeek";
import { PlanWorkspace } from "./PlanWorkspace";
import { Unreachable } from "./Unreachable";
import { useFigures } from "./useFigures";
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
  if (!plans.data) {
    return plans.isError || plans.fetchStatus === "paused" ? (
      <Unreachable error={plans.error} onRetry={() => void plans.refetch()} />
    ) : (
      <WeekLoading />
    );
  }
  const followed = plans.data.find((plan) => plan.is_active);
  if (followed) return <Week key={followed.id} planId={followed.id} />;
  // A list kept from before may be out of date: wait for the answer before moving on.
  if (plans.isFetching) return <WeekLoading />;
  return <Navigate to="/plans" replace />;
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
  const figures = useFigures(planId, plan.data?.document, plan.data?.is_active === true);
  const wide = useMediaQuery(WORKSPACE_QUERY);
  // The server still answers for a deleted plan (its history is kept), so for one that is not
  // followed the list says whether it is gone.
  const list = useQuery({ ...plansQuery, enabled: plan.data?.is_active === false });
  const unfollowed = plan.data?.is_active === false;
  // Until the list answers, a deleted plan's week must not be shown (without signal it may be).
  // Once the week is on the screen it stays: it may be unfollowed on another device meanwhile.
  const [shown, setShown] = useState(false);
  const checking = !shown && unfollowed && !list.isFetchedAfterMount && list.fetchStatus !== "paused";
  const deleted =
    unfollowed &&
    list.isFetchedAfterMount &&
    !list.isFetching &&
    list.isSuccess &&
    !list.data.some((other) => other.id === planId);

  const ready = plan.data !== undefined && !checking;
  if (ready && !shown) setShown(true);

  const offline =
    plan.fetchStatus === "paused" ||
    (plan.error instanceof ApiErrorClass && plan.error.code === NETWORK_ERROR);
  if (!plan.data && offline) {
    return <Unreachable error={plan.error} onRetry={() => void plan.refetch()} />;
  }
  if (deleted || (plan.isError && !plan.data)) {
    return (
      <div className="route-message">
        <ErrorState
          headingLevel={1}
          body={t("plan.load_failed")}
          onRetry={deleted ? undefined : () => void plan.refetch()}
          action={
            <Link to="/plans" className={buttonClass()}>
              {t("plan.all_plans")}
            </Link>
          }
        />
      </div>
    );
  }
  if (!plan.data || !ready) return <WeekLoading />;
  return (
    <PlanProvider value={{ plan: plan.data, change, undo, units, nameOf, exerciseOf, figures }}>
      {wide ? (
        <PlanWorkspace error={error} onDismissError={dismissError} />
      ) : (
        <PhoneWeek error={error} onDismissError={dismissError} />
      )}
    </PlanProvider>
  );
}
