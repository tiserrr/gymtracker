// The week of a plan: the workspace on a wide screen (1100 px and up), the phone's page below. Both
// edit the same cached plan through one usePlanMutation, so changes queue in one place.
// /plan/$planId shows the plan named; /plan the followed one, else it goes on to /plans.
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { type AgentChange, planQuery, plansQuery, todayQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { showNotice } from "../../lib/notices";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Loading } from "../placeholders/Page";
import { useLocalWorkout } from "../today/startWorkout";
import { useAgentChanges } from "./agentChanges";
import { AgentLine } from "./AgentLine";
import { ReviewSheet, useAfterReview } from "./ChangeReview";
import { PlanProvider, useExercises, useUnits } from "./planContext";
import { NotesProvider, useNotesOf } from "./planNotes";
import { PhoneWeek } from "./PhoneWeek";
import { PlanWorkspace } from "./PlanWorkspace";
import { ReviewWeek } from "./ReviewWeek";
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

/**
 * What agents changed in this plan: the line under its title, and the review once it is opened. The
 * review keeps the changes it was opened with; one that comes meanwhile gets a line of its own.
 */
function useReview(planId: string, known: string[] | undefined) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { review: asked = false } = useSearch({ strict: false }) as { review?: boolean };
  const [open, setOpen] = useState<AgentChange[] | null>(null);
  const after = useAfterReview();
  const today = useQuery({ ...todayQuery, enabled: false }).data;
  const local = useLocalWorkout();
  const training = Boolean(today?.active_session_id ?? local);
  // Never during a workout, unless the person comes from the agents' page to see it.
  const wanted = !training || asked;
  const { changes, coming, answered, failed } = useAgentChanges(planId, known, wanted, asked);

  if (asked && !open && changes?.length) setOpen(changes);
  // The address says it once: going back or loading the page again does not open it by itself.
  useEffect(() => {
    if (!asked || !(open || answered)) return;
    if (!open) showNotice({ message: t(failed ? "errors.network" : "review.nothing_left") });
    void navigate({
      to: "/plan/$planId",
      params: { planId },
      search: (had) => ({ ...had, review: undefined }),
      replace: true,
    });
  }, [asked, answered, open, failed, navigate, planId, t]);

  const isOpen = (change: AgentChange) => open?.some((one) => one.revision_id === change.revision_id);
  const waiting = changes?.filter((change) => !isOpen(change));
  return {
    open,
    line: !training && (
      <AgentLine changes={waiting} coming={coming && !open} onReview={() => setOpen(changes!)} />
    ),
    close: () => {
      setOpen(null);
      after("closed");
    },
    answered: () => {
      setOpen(null);
      after("answered");
    },
  };
}

function Week({ planId }: { planId: string }) {
  const { t } = useTranslation();
  const plan = useQuery(planQuery(planId));
  const notes = useNotesOf(usePlanMutation(planId));
  const units = useUnits();
  const { nameOf, exerciseOf } = useExercises(plan.data?.document);
  const figures = useFigures(planId, plan.data?.document, plan.data?.is_active === true);
  const wide = useMediaQuery(WORKSPACE_QUERY);
  const review = useReview(planId, plan.data && (plan.data.unseen_agent_changes ?? []));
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
    <PlanProvider
      value={{ plan: plan.data, change: notes.change, units, nameOf, exerciseOf, figures }}
    >
      <NotesProvider value={notes}>
        {!wide && <PhoneWeek notice={review.line} />}
        {wide && !review.open && <PlanWorkspace notice={review.line} />}
        {wide && review.open && (
          <ReviewWeek
            // Opened again with one that came meanwhile: a new review.
            key={review.open[0]!.revision_id}
            changes={review.open}
            notice={review.line}
            onClose={review.close}
            onAnswered={review.answered}
          />
        )}
        {!wide && review.open && (
          <ReviewSheet
            planId={planId}
            changes={review.open}
            onClose={review.close}
            onAnswered={review.answered}
          />
        )}
      </NotesProvider>
    </PlanProvider>
  );
}
