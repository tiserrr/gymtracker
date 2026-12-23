// Editing a plan: every change is an intent ("add a set to this item") that becomes ops, is shown
// at once, and is sent as PATCH /plans/{id} with the revision it was made against.
//
// - Optimistic: the cached plan shows the change straight away; the server's answer (the new
//   revision, and the new time prediction) replaces it.
// - One at a time: changes made quickly queue up, so no two PATCHes are in flight with the same
//   base. Each is sent on the revision the one before it produced.
// - Changed elsewhere: a 409 `plan_changed` means another device (or an agent) changed the plan
//   first. The plan is fetched again and the same intent is applied to it once more. If that
//   also fails, the change is rolled back and the user is told to reload.
// - Rollback: on any failure the cache goes back to the newest plan the server confirmed, with
//   the changes still waiting in the queue on top.
// - Undo (a revision, from History or the "Removed …" note) joins the same queue: it waits for
//   the changes before it, and its answer becomes the confirmed plan the next change builds on.
// - One queue per plan (and query client), shared by every screen that edits it, so leaving the
//   editor for History while a change is still being sent keeps the order.
// - What was worked out from the plan (prepared workouts, the board, Today) is asked for again
//   once, when the queue is empty: a burst of quick changes ends in one round of requests.
import { hashKey, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { api, ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { planQueue } from "../../api/planQueues";
import { planChanged, planQuery, type PlanOut, revisionsQuery, undoRevision } from "../../api/queries";
import { applyOps, type PlanDocument, type PlanOp } from "./ops";

/** Ops for the plan as it is now. Called again on a fresh plan after a 409. */
export type PlanIntent = (doc: PlanDocument) => PlanOp[];

interface Waiting {
  ops: PlanOp[];
}

/**
 * The queue: the tail of the promise chain, the changes not yet confirmed (in order), and the
 * newest plan the server confirmed (what a rollback returns to).
 */
interface Queue {
  tail: Promise<unknown>;
  waiting: Waiting[];
  confirmed: PlanOut | null;
  /** Something was saved since the figures worked out from the plan were last asked for. */
  saved: boolean;
}

function queueFor(client: QueryClient, planId: string): Queue {
  return planQueue<Queue>(client, planId, () => ({
    tail: Promise.resolve(),
    waiting: [],
    confirmed: null,
    saved: false,
  }));
}

/** Put `work` at the end of the queue. The last one to finish says that the plan changed. */
function enqueue<T>(queue: Queue, planId: string, work: () => Promise<T>): Promise<T> {
  const result = queue.tail.then(work);
  const tail = result
    .catch(() => undefined)
    .then(() => {
      if (queue.tail !== tail || !queue.saved) return;
      queue.saved = false;
      void planChanged(planId);
    });
  queue.tail = tail;
  return result;
}

/** Resolves once every change made to the plan so far was sent (or given up). */
export async function planSettled(client: QueryClient, planId: string): Promise<void> {
  await queueFor(client, planId).tail;
}

export function usePlanMutation(planId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = useMemo(() => planQuery(planId).queryKey, [planId]);
  const [error, setError] = useState<string | null>(null);

  /** The server's plan with every change still waiting shown on top. */
  const showWithWaiting = useCallback(
    (server: PlanOut) => {
      const queue = queueFor(client, planId);
      let document = server.document;
      for (const change of queue.waiting) {
        try {
          document = applyOps(document, change.ops);
        } catch {
          // It no longer fits this plan; the server will say so when it is sent.
        }
      }
      client.setQueryData(key, { ...server, document });
    },
    [client, key, planId],
  );

  // A refetch of the plan (on mount, on focus) must not wipe out changes still waiting: cancel
  // one in flight when a change is made, and put the waiting changes back on top of any that
  // lands meanwhile.
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          !event.action.manual &&
          queueFor(client, planId).waiting.length > 0 &&
          event.query.queryHash === hashKey(key)
        ) {
          showWithWaiting(event.action.data as PlanOut);
        }
      }),
    [client, key, planId, showWithWaiting],
  );

  const send = useCallback(
    async (intent: PlanIntent, change: Waiting): Promise<PlanOut | null> => {
      const queue = queueFor(client, planId);
      const patch = (base: string, ops: PlanOp[]) =>
        api<PlanOut>(`/api/v1/plans/${planId}`, {
          method: "PATCH",
          json: { base_revision_id: base, ops },
        });
      const done = (result: PlanOut) => {
        queue.confirmed = result;
        queue.saved = true;
        queue.waiting.splice(queue.waiting.indexOf(change), 1);
        showWithWaiting(result);
        void client.invalidateQueries({ queryKey: revisionsQuery(planId).queryKey });
        return result;
      };
      const fail = (message: string) => {
        queue.waiting.splice(queue.waiting.indexOf(change), 1);
        if (queue.confirmed) showWithWaiting(queue.confirmed);
        setError(message);
        return null;
      };

      // The revision the previous change produced (optimistic updates keep `revision_id`).
      const base = queue.confirmed?.revision_id ?? client.getQueryData<PlanOut>(key)!.revision_id;
      try {
        return done(await patch(base, change.ops));
      } catch (first) {
        if (!(first instanceof ApiErrorClass) || first.code !== "plan_changed") {
          return fail(errorMessage(t, first));
        }
      }
      // Changed elsewhere: apply the same intent to the fresh plan, once.
      try {
        const fresh = await api<PlanOut>(`/api/v1/plans/${planId}`);
        queue.confirmed = fresh;
        const ops = intent(fresh.document);
        if (ops.length === 0) {
          return done(fresh);
        }
        change.ops = ops;
        return done(await patch(fresh.revision_id, ops));
      } catch (second) {
        const changedAgain =
          (second instanceof ApiErrorClass && second.code === "plan_changed") ||
          (second instanceof Error && second.message === "unknown_id");
        return fail(changedAgain ? t("plan.changed_elsewhere") : errorMessage(t, second));
      }
    },
    [client, key, planId, showWithWaiting, t],
  );

  /** Make a change. Resolves with the server's plan, or null if it was not saved. */
  const change = useCallback(
    (intent: PlanIntent): Promise<PlanOut | null> => {
      const queue = queueFor(client, planId);
      const current = client.getQueryData<PlanOut>(key);
      if (!current) return Promise.resolve(null);
      let ops: PlanOp[];
      let document: PlanDocument;
      try {
        ops = intent(current.document);
        document = applyOps(current.document, ops);
      } catch {
        return Promise.resolve(null); // the thing it changes is gone already
      }
      if (ops.length === 0) return Promise.resolve(null);
      if (queue.waiting.length === 0) queue.confirmed = current;
      void client.cancelQueries({ queryKey: key, exact: true });
      setError(null);
      const entry: Waiting = { ops };
      queue.waiting.push(entry);
      client.setQueryData(key, { ...current, document });
      return enqueue(queue, planId, () => send(intent, entry));
    },
    [client, key, planId, send],
  );

  /** Undo one revision, after every change before it. Rejects with the API's error. */
  const undo = useCallback(
    (revisionId: string, mode: "only_this" | "restore_before"): Promise<PlanOut> => {
      const queue = queueFor(client, planId);
      return enqueue(queue, planId, async () => {
        const plan = await undoRevision(planId, revisionId, mode);
        queue.confirmed = plan;
        queue.saved = true;
        showWithWaiting(plan);
        return plan;
      });
    },
    [client, planId, showWithWaiting],
  );

  return { change, undo, error, dismissError: () => setError(null) };
}

function errorMessage(t: TFunction, error: unknown): string {
  if (error instanceof ApiErrorClass && error.code === NETWORK_ERROR) return t("plan.save_offline");
  return t("plan.save_failed");
}
