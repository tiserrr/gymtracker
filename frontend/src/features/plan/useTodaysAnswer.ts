// Today's answer about the open plan, if it was given today: the app stays open overnight, and
// yesterday's does not say what is offered or which day is today.
import { useQuery } from "@tanstack/react-query";

import { todayQuery } from "../../api/queries";
import { userDate } from "../../offline/today";
import { useUserDate } from "../today/useUserDate";
import { usePlan } from "./planContext";

export function useTodaysAnswer() {
  const { plan } = usePlan();
  const { data, dataUpdatedAt, isFetching } = useQuery({ ...todayQuery, enabled: plan.is_active });
  const date = useUserDate();
  const current = data?.plan_id === plan.id && userDate(dataUpdatedAt) === date;
  return { today: current ? data : undefined, coming: !current && isFetching };
}
