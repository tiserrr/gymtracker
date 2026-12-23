// Whether pressing Plan leads back to the list it was pressed on: with no plan followed, /plan goes
// on to /plans. The link then replaces the entry in the history instead of leaving the list twice.
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";

import { plansQuery } from "../api/queries";

export function usePlanStays(): boolean {
  const onList = useLocation({ select: (location) => location.pathname === "/plans" });
  // Only what the list itself has loaded; the menu asks for nothing.
  const { data } = useQuery({ ...plansQuery, enabled: false });
  return onList && data !== undefined && !data.some((plan) => plan.is_active);
}
