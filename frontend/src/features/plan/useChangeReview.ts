// Answering agents' changes: Undo takes one back, Keep says that the person has seen it. Nothing is
// said to be done before the server says so. It marks a change as seen in the same step as it takes
// it back, so a change is never gone from the line without an answer, and one that could not be
// undone is still there to be looked at.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, isNetworkError } from "../../api/client";
import {
  activatePlan,
  type AgentChange,
  changesAnswered,
  keepChanges,
  type PlanOut,
  planQuery,
  plansQuery,
  revisionConflicts,
  revisionsQuery,
  type RevisionSummary,
} from "../../api/queries";
import { showNotice } from "../../lib/notices";
import { undoneSentence } from "./agentChanges";
import type { UndoMode } from "./UndoConflict";
import { ANSWER_LOST, usePlanMutation } from "./usePlanMutation";

/** An undo can be undone too, and that again: only the last one of such a row counts. */
export function isUndone(revisions: RevisionSummary[], id: string): boolean {
  return revisions.some((later) => later.undoes_revision_id === id && !isUndone(revisions, later.id));
}

/** What became of a change while the review is open. */
export interface Outcome {
  said: string;
  /** The revision that took it back, while "Put it back" is offered. */
  undoneBy?: string;
}

/** Takes an undo back, also after the screen it was made on is gone: the note offers it. */
export function usePutBack(planId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { undo } = usePlanMutation(planId);
  /** True when it is in the plan again. Says why not, if it is not. */
  const putBack = async (undoneBy: string): Promise<string | null> => {
    try {
      // Changed again meanwhile: putting back only a part, unasked, could undo what came later.
      if ((await revisionConflicts(planId, undoneBy)).length > 0) {
        const revisions = await client.fetchQuery(revisionsQuery(planId));
        if (isUndone(revisions, undoneBy)) return t("review.is_back");
        showNotice({
          message: t("review.not_back"),
          actionLabel: t("review.history"),
          onAction: () => void navigate({ to: "/plan/$planId/history", params: { planId } }),
        });
        return null;
      }
      const { as_it_was } = await undo(undoneBy, "only_this");
      return t(as_it_was === null ? "review.is_back_some" : "review.is_back");
    } catch (error) {
      const lost = error instanceof ApiErrorClass && error.code === ANSWER_LOST;
      showNotice({
        message: t(lost ? "plan.undo_unknown" : "review.back_failed"),
        actionLabel: t("review.put_back"),
        onAction: () => void putBackAndSay(undoneBy),
      });
      return null;
    }
  };
  const putBackAndSay = async (undoneBy: string) => {
    const message = await putBack(undoneBy);
    if (message) showNotice({ message });
  };
  return { putBack, putBackAndSay };
}

/** The plan the person followed until this one: the way back when an agent made them a new one. */
export function useFollowedBefore(plan: PlanOut | undefined, wanted: boolean): PlanOut | undefined {
  const plans = useQuery({ ...plansQuery, enabled: wanted && plan?.is_active === true });
  if (!wanted || !plan?.is_active) return undefined;
  return plans.data
    ?.filter((other) => other.id !== plan.id && other.followed_since !== null)
    .sort((a, b) => Date.parse(b.followed_since!) - Date.parse(a.followed_since!))[0];
}

/**
 * `changes`: those on the screen, which stay the same while it is open. `onAnswered` is called when
 * none of them waits any more.
 */
export function useChangeReview(planId: string, changes: AgentChange[], onAnswered: () => void) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { undo } = usePlanMutation(planId);
  const { putBack, putBackAndSay } = usePutBack(planId);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ about: string; text: string } | null>(null);
  const [conflict, setConflict] = useState<{ change: AgentChange; ids: string[] } | null>(null);
  const running = useRef(false);
  // Closed while an answer was on its way: a note says what became of it.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const waiting = changes.filter((change) => !outcomes.has(change.revision_id));

  /** One answer at a time: a second press while one is on its way does nothing. */
  const one = async (about: string, work: () => Promise<void>, explain: (error: unknown) => string) => {
    if (running.current) return;
    running.current = true;
    setBusy(about);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      if (here.current) setProblem({ about, text: explain(error) });
      else showNotice({ message: explain(error) });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  /** Say what became of them. When that was the last, the review closes and a note says it. */
  const answer = (found: Map<string, Outcome>) => {
    const all = new Map([...outcomes, ...found]);
    if (here.current && changes.some((change) => !all.has(change.revision_id))) {
      setOutcomes(all);
      return;
    }
    const [{ said, undoneBy }] = [...found.values()] as [Outcome];
    if (here.current) onAnswered();
    showNotice({
      message: said,
      ...(undoneBy && {
        actionLabel: t("review.put_back"),
        onAction: () => void putBackAndSay(undoneBy),
      }),
    });
  };

  const whyNotUndone = (error: unknown) => {
    if (isNetworkError(error)) return t("errors.network");
    if (error instanceof ApiErrorClass && error.code === ANSWER_LOST) return t("plan.undo_unknown");
    if (error instanceof ApiErrorClass && error.code === "nothing_to_undo")
      return t("history.nothing_to_undo");
    return t("history.undo_failed");
  };

  const take = async (change: AgentChange, mode: UndoMode) => {
    const id = change.revision_id;
    // "Restore the plan as it was" takes the later ones back as well: they come before it here.
    const with_ =
      mode === "only_this"
        ? []
        : waiting.slice(0, waiting.indexOf(change)).map(({ revision_id }) => revision_id);
    const undone = await undo(id, mode, with_);
    changesAnswered(planId, [id, ...with_]);
    const said =
      mode === "only_this"
        ? undoneSentence(t, change, undone.as_it_was, i18n.language)
        : t(undone.as_it_was === "plan" ? "review.undone_before" : "review.undone_some");
    const found = new Map<string, Outcome>([[id, { said, undoneBy: undone.revision_id }]]);
    for (const other of with_) found.set(other, { said: t("review.undone_with") });
    answer(found);
  };

  /** Undo one change; `mode` once the person has chosen what happens to later ones. */
  const undoChange = (change: AgentChange, mode?: UndoMode) =>
    one(
      change.revision_id,
      async () => {
        setConflict(null);
        if (mode) return take(change, mode);
        const ids = await revisionConflicts(planId, change.revision_id);
        if (ids.length === 0) return take(change, "only_this");
        // Undone on another device, or by the agent itself: that too is a later change.
        const revisions = await client.fetchQuery(revisionsQuery(planId));
        if (!isUndone(revisions, change.revision_id)) return setConflict({ change, ids });
        await keepChanges(planId, [change.revision_id]);
        void client.invalidateQueries({ queryKey: planQuery(planId).queryKey, exact: true });
        answer(new Map([[change.revision_id, { said: t("review.already") }]]));
      },
      whyNotUndone,
    );

  /** They stay as they are, and the person has seen them. */
  const keep = () =>
    one(
      "keep",
      async () => {
        await keepChanges(planId, waiting.map((change) => change.revision_id));
        if (here.current) onAnswered();
      },
      (error) => (isNetworkError(error) ? t("errors.network") : t("review.keep_failed")),
    );

  /** Back to the plan followed before a new one. The new one stays in All plans. */
  const followAgain = (before: PlanOut) =>
    one(
      "keep",
      async () => {
        await activatePlan(before.id);
        const back = () => {
          activatePlan(planId).catch(() => showNotice({ message: t("plan.follow_failed") }));
        };
        // They follow the old plan now, whatever becomes of this: then the line stays on the new one.
        await keepChanges(planId, waiting.map((change) => change.revision_id)).catch(() => undefined);
        if (here.current) onAnswered();
        showNotice({
          message: t("review.following_again", { name: before.document.name }),
          actionLabel: t("review.put_back"),
          onAction: back,
        });
      },
      () => t("plan.follow_failed"),
    );

  /** From inside a review that is still open. */
  const putBackHere = (change: AgentChange) =>
    one(
      change.revision_id,
      async () => {
        const said = await putBack(outcomes.get(change.revision_id)!.undoneBy!);
        if (said) setOutcomes(new Map([...outcomes, [change.revision_id, { said }]]));
      },
      () => t("review.back_failed"),
    );

  return {
    waiting,
    outcomes,
    busy,
    problem,
    conflict,
    undoChange,
    keep,
    followAgain,
    putBackHere,
    cancelConflict: () => setConflict(null),
  };
}
