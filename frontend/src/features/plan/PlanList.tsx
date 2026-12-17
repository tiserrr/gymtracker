// /plan: the user's plans. With none yet (where Today's "Create your first plan" lands), one
// button makes an empty plan and opens it. The active plan is the one Today follows.
// Deleting a plan asks first, and keeps the workouts logged with it.
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { activatePlan, createPlan, deletePlan, type PlanOut, plansQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { ConfirmDelete, DeletedNote } from "../../components/ConfirmDelete";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { roundedMinutes } from "../../lib/time";
import { Page } from "../placeholders/Page";

export function PlanList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const plans = useQuery(plansQuery);
  const create = useMutation({
    mutationFn: () =>
      createPlan({ name: t("plan.new_name"), notes: "", schedule: "weekdays", workouts: [] }),
    onSuccess: (plan) => navigate({ to: "/plan/$planId", params: { planId: plan.id } }),
  });
  const activate = useMutation({ mutationFn: activatePlan });
  const [asking, setAsking] = useState<PlanOut | null>(null);
  const [deleted, setDeleted] = useState<PlanOut | null>(null);

  const createButton = (main: boolean) => (
    <Button variant={main ? "primary" : "secondary"} busy={create.isPending} onClick={() => create.mutate()}>
      {t("plan.create")}
    </Button>
  );

  return (
    <Page title={t("plan.plans")}>
      {plans.isError && <ErrorState body={t("errors.network")} onRetry={() => void plans.refetch()} />}
      {create.isError && <ErrorState body={t("plan.create_failed")} />}
      {deleted && <DeletedNote key={deleted.id} name={deleted.document.name} />}
      {plans.data?.length === 0 && (
        <EmptyState title={t("today.no_plan")} body={t("plan.first_body")} action={createButton(true)} />
      )}
      {plans.data && plans.data.length > 0 && (
        <>
          <ul className="plan-list">
            {plans.data.map((plan) => (
              <li key={plan.id} className="plan-list__row">
                <Link to="/plan/$planId" params={{ planId: plan.id }} className="plan-list__link">
                  <b>{plan.document.name}</b>
                  <span className="mute num">
                    {t("plan.week_summary", {
                      count: (plan.document.workouts ?? []).length,
                      minutes: roundedMinutes(plan.prediction.week_total_s),
                    })}
                  </span>
                </Link>
                <span className="plan-list__actions">
                  {plan.is_active ? (
                    <span className="plan-list__active">{t("plan.active")}</span>
                  ) : (
                    <Button
                      busy={activate.isPending && activate.variables === plan.id}
                      onClick={() => activate.mutate(plan.id)}
                    >
                      {t("plan.make_active")}
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    aria-label={t("plan.delete_named", { name: plan.document.name })}
                    onClick={() => {
                      setDeleted(null);
                      setAsking(plan);
                    }}
                  >
                    {t("delete.button")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {createButton(false)}
        </>
      )}
      {asking && (
        <ConfirmDelete
          question={t("plan.delete_question", { name: asking.document.name })}
          body={t(asking.is_active ? "plan.delete_active_body" : "plan.delete_body")}
          confirmLabel={t("plan.delete_confirm")}
          remove={() => deletePlan(asking.id)}
          onClose={() => setAsking(null)}
          onDeleted={() => {
            setDeleted(asking);
            setAsking(null);
          }}
        />
      )}
    </Page>
  );
}
