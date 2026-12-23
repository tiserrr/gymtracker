// "Start Day B" on the desktop's week: only what Today offers of this plan, or "Resume" for the
// workout going on. It starts the way Today does.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { todayQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { StartFailed, useLocalWorkout, useStartWorkout } from "../today/startWorkout";
import { useUserDate } from "../today/useUserDate";
import { userDate } from "../../offline/today";
import { usePlan } from "./planContext";
import { planSettled } from "./usePlanMutation";

export function StartWorkout() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { plan } = usePlan();
  const today = useQuery({ ...todayQuery, enabled: plan.is_active });
  const date = useUserDate();
  const local = useLocalWorkout();
  // What was just changed belongs in the workout, so its saving is waited for.
  const start = useStartWorkout(plan.id, () => planSettled(client, plan.id));

  if (!plan.is_active || today.data?.plan_id !== plan.id) return null;
  const active = today.data.active_session_id ?? local;
  if (active) {
    return (
      <Button
        variant="primary"
        size="small"
        onClick={() =>
          void navigate({ to: "/workout/$sessionId", params: { sessionId: active } })
        }
      >
        {t("today.resume")}
      </Button>
    );
  }
  // An answer from yesterday does not say what is offered today.
  const offered = userDate(today.dataUpdatedAt) === date ? today.data.workouts[0] : undefined;
  const workout = (plan.document.workouts ?? []).find((w) => w.id === offered?.workout_id);
  const empty = (workout?.sections ?? []).every((section) => !section.items?.length);
  if (!workout || empty) return null;
  return (
    <>
      {start.isError && <StartFailed />}
      <Button
        variant="primary"
        size="small"
        busy={start.isPending}
        onClick={() => start.mutate(workout.id)}
      >
        {t("plan.start", { name: workout.name })}
      </Button>
    </>
  );
}
