// Editing a plan: every change is an intent ("add a set to this item") that becomes ops, is shown
// at once, and is sent as PATCH /plans/{id} with the revision it was made against.
//
// - Optimistic: the cached plan shows the change straight away; the server's answer (the new
//   revision, and the new time prediction) replaces it.
// - One at a time: changes made quickly queue up, so no two PATCHes are in flight with the same
//   base. Each is sent on the revision the one before it produced.
// - The queue keeps intents, not ops. The ops are worked out from the newest plan the server
//   confirmed, when a change is sent and whenever the screen is made again, so a change behind one
//   that failed, was undone or met another device's still does what was meant.
// - Changed elsewhere: a 409 `plan_changed` means another device (or an agent) changed the plan
//   first. The plan is fetched again and the change is sent once more. One that finds nothing to
//   do any more (its exercise is gone) is dropped, and the user is told; those behind it still go.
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
import { applyOps, withIds, type PlanDocument, type PlanOp } from "./ops";

/** Ops for the plan as it is now. Called again whenever the plan under it has changed. */
export type PlanIntent = (doc: PlanDocument) => PlanOp[];

interface Waiting {
  intent: PlanIntent;
  /** The ids it made for new things, the same each time it is worked out. */
  ids: string[];
}

/** A change on `doc`: its ops and the plan with them. Null when it finds nothing to do there. */
function workOut({ intent, ids }: Waiting, doc: PlanDocument) {
  try {
    const ops = withIds(ids, () => intent(doc));
    return ops.length > 0 ? { ops, document: applyOps(doc, ops) } : null;
  } catch {
    return null; // the thing it changes is gone
  }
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
    .then(async () => {
      if (queue.tail !== tail || !queue.saved) return;
      queue.saved = false;
      await planChanged(planId);
    });
  queue.tail = tail;
  return result;
}

/**
 * Resolves once every change made to the plan so far was sent (or given up) and what was worked
 * out from the plan before them counts as old.
 */
export async function planSettled(client: QueryClient, planId: string): Promise<void> {
  await queueFor(client, planId).tail;
}

export function usePlanMutation(planId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = useMemo(() => planQuery(planId).queryKey, [planId]);
  const [error, setError] = useState<string | null>(null);

  /**
   * The server's plan with every change still waiting shown on top. Not for a queue forgotten by a
   * sign-out meanwhile: its answers are of someone else than who is here now.
   */
  const showWithWaiting = useCallback(
    (queue: Queue, server: PlanOut) => {
      if (queueFor(client, planId) !== queue) return;
      let document = server.document;
      for (const change of queue.waiting) document = workOut(change, document)?.document ?? document;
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
          showWithWaiting(queueFor(client, planId), event.action.data as PlanOut);
        }
      }),
    [client, key, planId, showWithWaiting],
  );

  /** The server's newest plan is `plan`: one still being read is older, and must not follow it. */
  const confirm = useCallback(
    (queue: Queue, plan: PlanOut) => {
      queue.confirmed = plan;
      queue.saved = true;
      void client.cancelQueries({ queryKey: key, exact: true });
      showWithWaiting(queue, plan);
      void client.invalidateQueries({ queryKey: revisionsQuery(planId).queryKey });
    },
    [client, key, planId, showWithWaiting],
  );

  const send = useCallback(
    async (queue: Queue, change: Waiting): Promise<PlanOut | null> => {
      const leave = () => queue.waiting.splice(queue.waiting.indexOf(change), 1);
      const fail = (message: string) => {
        leave();
        showWithWaiting(queue, queue.confirmed!);
        // The first thing that went wrong is why the ones behind it did.
        setError((now) => now ?? message);
        return null;
      };
      for (let attempt = 1; ; attempt++) {
        const base = queue.confirmed!; // set by `change`, before anything is sent
        const worked = workOut(change, base.document);
        if (!worked) return fail(t("plan.changed_elsewhere"));
        try {
          const saved = await api<PlanOut>(`/api/v1/plans/${planId}`, {
            method: "PATCH",
            json: { base_revision_id: base.revision_id, ops: worked.ops },
          });
          leave();
          confirm(queue, saved);
          return saved;
        } catch (error) {
          if (!(error instanceof ApiErrorClass) || error.code !== "plan_changed")
            return fail(errorMessage(t, error));
          if (attempt === 2) return fail(t("plan.changed_elsewhere"));
        }
        try {
          queue.confirmed = await api<PlanOut>(`/api/v1/plans/${planId}`);
        } catch (error) {
          return fail(errorMessage(t, error));
        }
      }
    },
    [confirm, planId, showWithWaiting, t],
  );

  /**
   * Make a change. Resolves with the server's plan, or null if it was not saved. Null at once when
   * it finds nothing to do.
   */
  const change = useCallback(
    (intent: PlanIntent): Promise<PlanOut | null> | null => {
      const queue = queueFor(client, planId);
      const current = client.getQueryData<PlanOut>(key);
      const entry: Waiting = { intent, ids: [] };
      const worked = current && workOut(entry, current.document);
      if (!worked) return null;
      if (queue.waiting.length === 0) queue.confirmed = current;
      void client.cancelQueries({ queryKey: key, exact: true });
      setError(null);
      queue.waiting.push(entry);
      client.setQueryData(key, { ...current, document: worked.document });
      return enqueue(queue, planId, () => send(queue, entry));
    },
    [client, key, planId, send],
  );

  /** Undo one revision, after every change before it. Rejects with the API's error. */
  const undo = useCallback(
    (revisionId: string, mode: "only_this" | "restore_before"): Promise<PlanOut> => {
      const queue = queueFor(client, planId);
      return enqueue(queue, planId, async () => {
        const plan = await undoRevision(planId, revisionId, mode);
        confirm(queue, plan);
        return plan;
      });
    },
    [client, confirm, planId],
  );

  const dismissError = useCallback(() => setError(null), []);
  return { change, undo, error, dismissError };
}

function errorMessage(t: TFunction, error: unknown): string {
  if (error instanceof ApiErrorClass && error.code === NETWORK_ERROR) return t("plan.save_offline");
  return t("plan.save_failed");
}
