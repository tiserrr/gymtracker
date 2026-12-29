// What agents changed in a plan and the person has not looked at yet (redesign spec §8.1): the
// sentence that says so, the rows of the review, and how the screens learn of a new one.
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useSyncExternalStore } from "react";

import {
  type AgentChange,
  planChanged,
  planQuery,
  providersQuery,
  type UndoneOut,
  unseenQuery,
} from "../../api/queries";
import { type ChangeLine, placeNames, subjectOf } from "./changeWords";

/** While a plan is on the screen and agents are switched on, so often it is looked for new ones. */
const LOOK_MS = 30_000;
/** The server lists no more at once. */
const MOST_LISTED = 50;

const subscribeOnline = (look: () => void) => onlineManager.subscribe(look);
const isOnline = () => onlineManager.isOnline();

/**
 * The changes of agents to look at. `known` are the ids that came with the plan (or with Today): so
 * nothing is asked for when there are none, and the line's room is there before its words.
 *
 * An agent may change the plan while it is on the screen. Then what is shown is asked for again;
 * the person's own changes wait in the plan's queue and stay on top of it (`usePlanMutation`).
 *
 * `sure`: ask the server whatever `known` says, which may be a copy from before the change.
 */
export function useAgentChanges(
  planId: string,
  known: string[] | undefined,
  wanted: boolean,
  sure = false,
) {
  const client = useQueryClient();
  const online = useSyncExternalStore(subscribeOnline, isOnline);
  const agents = useQuery({ ...providersQuery, enabled: false }).data?.agents === true;
  const ids = (known ?? []).join();
  const enabled = wanted && online && (sure || ids !== "");
  const unseen = useQuery({
    ...unseenQuery(planId),
    enabled,
    refetchOnMount: sure ? "always" : true,
  });

  useEffect(() => {
    if (!wanted || !agents || !online) return;
    const look = () => {
      if (!document.hidden) void client.prefetchQuery({ ...unseenQuery(planId), staleTime: 1_000 });
    };
    const timer = setInterval(look, LOOK_MS);
    // Back from the agent's window, which may have been beside this one all the time.
    window.addEventListener("focus", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", look);
    };
  }, [client, planId, wanted, agents, online]);

  // The list and the plan on the screen say different things: one of them is old. Both are asked for
  // again, once for each way they differ, whatever the answer.
  const listed = unseen.data?.map((change) => change.revision_id).join();
  const differ = wanted && known !== undefined && listed !== undefined && listed !== ids;
  useEffect(() => {
    if (!differ) return;
    void client.invalidateQueries({ queryKey: planQuery(planId).queryKey, exact: true });
    void client.invalidateQueries({ queryKey: unseenQuery(planId).queryKey });
    void planChanged(planId);
  }, [client, planId, differ, ids, listed]);

  return {
    // One look that fails takes nothing away that is there.
    changes: enabled ? unseen.data : undefined,
    /** Being asked for, for the first time. After one that failed no room is kept for the next. */
    coming: enabled && unseen.isPending && unseen.errorUpdateCount === 0,
    /** The server has said since this screen was opened, or cannot be asked. */
    answered: !online || (unseen.isFetchedAfterMount && !unseen.isFetching),
    failed: !online || unseen.isError,
  };
}

// ---- In words

/** "Claude changed Friday", "Claude made 3 changes", "Claude made a new plan". */
export function changesSentence(t: TFunction, changes: AgentChange[], locale: string): string {
  const [newest] = changes;
  const made = changes.find((change) => change.kind === "made");
  // What was changed in a plan nobody has seen yet is part of making it.
  if (made) return t("review.made", { name: made.agent });
  const name = newest!.agent;
  const count = changes.length;
  if (count === 1)
    return t("review.changed", { name, what: placeNames(newest!, locale) ?? t("agents.line.your_plan") });
  const more = count >= MOST_LISTED;
  if (changes.some((change) => change.agent !== name))
    return t(more ? "review.at_least_agents" : "review.many_agents", { count });
  return t(more ? "review.at_least" : "review.many", { name, count });
}

/** Lines after which a day's name does not say what is as it was. */
const WHOLE_WORKOUT = new Set<ChangeLine["key"]>([
  "workout_added",
  "workout_removed",
  "workout_renamed",
  "workout_day",
  "workout_order",
]);

/** "Undone. Friday is as it was.": only what is true now, with later changes still in the plan. */
export function undoneSentence(
  t: TFunction,
  change: Pick<AgentChange, "lines" | "workouts" | "whole_plan">,
  now: UndoneOut["as_it_was"],
  locale: string,
): string {
  if (now === null) return t("review.undone_some");
  const what = change.lines.some(({ key }) => WHOLE_WORKOUT.has(key)) ? null : placeNames(change, locale);
  if (what) {
    const days = new Set(change.workouts.map(({ name, weekday }) => weekday ?? name));
    return t("review.undone_place", { what, count: days.size });
  }
  return t(now === "plan" ? "review.undone_plan" : "review.undone_all");
}

// ---- The rows of the review

export interface ChangeRow {
  /** Whom it is about; none for a line about the workout or the plan. */
  slugs: string[];
  lines: ChangeLine[];
}
export interface ChangeGroup {
  /** The workout's name; null for the plan itself. */
  workout: string | null;
  /** Not all were listed: "And 3 more changes" belongs to no workout. */
  more: boolean;
  rows: ChangeRow[];
}

/** What a row stands under. A new superset stands under its first exercise, and names the others. */
const rowSubject = (line: ChangeLine) =>
  line.key === "group_made" ? subjectOf(line).slice(0, 1) : subjectOf(line);

/** The lines by workout, all of one exercise in one row. */
export function groupsOf(lines: ChangeLine[]): ChangeGroup[] {
  const groups: ChangeGroup[] = [];
  for (const line of lines) {
    const workout = line.workout ?? null;
    const more = line.key === "more";
    let group = groups.find((one) => one.workout === workout && one.more === more);
    if (!group) groups.push((group = { workout, more, rows: [] }));
    const slugs = rowSubject(line);
    const same = slugs.length > 0 && group.rows.find((row) => row.slugs.join() === slugs.join());
    if (same) same.lines.push(line);
    else group.rows.push({ slugs, lines: [line] });
  }
  return groups;
}

/** Whether an exercise of the week is one the changes are about, by its workout's name. */
export function marksOf(changes: AgentChange[]): (workout: string, slug: string) => boolean {
  const marked = new Set<string>();
  const added = new Set<string>();
  for (const line of changes.flatMap((change) => change.lines)) {
    if (line.key === "workout_added") added.add(line.workout!);
    for (const slug of subjectOf(line)) marked.add(JSON.stringify([line.workout, slug]));
  }
  return (workout, slug) => added.has(workout) || marked.has(JSON.stringify([workout, slug]));
}
