// The address of /progress: which view, over which period, and for which lift (spec §6). A value
// that is not one of these falls back to the default, so any link opens something.
import { useRouterState } from "@tanstack/react-router";

import type { PeriodKey } from "../../api/progress";

export const VIEWS = ["strength", "wall", "plates", "compare", "time", "records"] as const;
export type View = (typeof VIEWS)[number];

export const PERIODS: PeriodKey[] = ["4w", "12w", "1y", "all"];

/** The views with a list of lifts beside them. */
export const LIST_VIEWS: View[] = ["strength", "wall", "plates"];

export interface ProgressSearch {
  view: View;
  period: PeriodKey;
  lift?: string;
}

/** What a view is given. */
export interface ViewProps {
  period: PeriodKey;
  lift?: string;
}

export function progressSearch(search: Record<string, unknown>): ProgressSearch {
  const { view, period, lift } = search;
  return {
    view: VIEWS.includes(view as View) ? (view as View) : "strength",
    period: PERIODS.includes(period as PeriodKey) ? (period as PeriodKey) : "12w",
    ...(typeof lift === "string" && lift ? { lift } : {}),
  };
}

/** What the address asks for, with the defaults filled in. */
export function useProgressSearch(): ProgressSearch {
  return progressSearch(useRouterState({ select: (state) => state.location.search }));
}
