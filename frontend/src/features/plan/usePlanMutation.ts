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
// - A lost answer: with weak signal the server may save a change whose answer never comes. So each
//   change chooses the id of its revision, and the server makes a revision with one id only once:
//   the same change is sent again, and the answer says what became of it, also when another device
//   changed the plan since. Only an answer decides: "not saved" is never a guess.
// - Still no answer: it is not known. The change stays on the screen and at the head of the queue
//   (taken off, it would be made again, and be there twice), `unsure` says so, and those behind it
//   wait. It is sent again before the next change or undo, when signal comes back, and when the
//   plan is read again. A change that never left this device (the browser is offline) is certain.
// - Rollback: on any failure the cache goes back to the newest plan the server confirmed, with
//   the changes still waiting in the queue on top.
// - Undo (a revision, from History or the "Removed …" note) joins the same queue: it waits for
//   the changes before it, and its answer becomes the confirmed plan the next change builds on.
// - One queue per plan (and query client), shared by every screen that edits it, so leaving the
//   editor for History while a change is still being sent keeps the order.
// - What was worked out from the plan (prepared workouts, the board, Today) is asked for again
//   once, when the queue is empty: a burst of quick changes ends in one round of requests.
import { hashKey, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { api, ApiErrorClass, isNetworkError, NETWORK_ERROR } from "../../api/client";
import { planQueue } from "../../api/planQueues";
import { planChanged, planQuery, type PlanOut, revisionsQuery, undoRevision } from "../../api/queries";
import { applyOps, withIds, type PlanDocument, type PlanOp } from "./ops";

/** Ops for the plan as it is now. Called again whenever the plan under it has changed. */
export type PlanIntent = (doc: PlanDocument) => PlanOp[];

/** Thrown by `undo` when the server may have done it: its answer was lost, twice. */
export const ANSWER_LOST = "answer_lost";

/** Why a change was not saved (a key of the texts). */
type Failure = "plan.changed_elsewhere" | "plan.save_failed" | "plan.save_offline";

interface Waiting {
  intent: PlanIntent;
  /** The ids it made for new things, the same each time it is worked out. */
  ids: string[];
  /** The id its revision gets, the same each time it is sent. */
  revisionId: string;
  /** It was sent and the answer was lost: the server may have it. */
  maybeSaved: boolean;
  /** Says what became of it: the server's plan, or null when it was not saved. */
  settle: (saved: PlanOut | null) => void;
}

/** A change on `doc`: its ops and the plan with them. Null when it finds nothing to do there. */
function workOut({ intent, ids }: Pick<Waiting, "intent" | "ids">, doc: PlanDocument) {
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
  client: QueryClient;
  planId: string;
  tail: Promise<unknown>;
  waiting: Waiting[];
  /** The first of `waiting`: those whose turn has come. More than one only behind a lost answer. */
  due: Waiting[];
  confirmed: PlanOut | null;
  /** Something was saved since the figures worked out from the plan were last asked for. */
  saved: boolean;
  /** It is not known whether the first change was saved. */
  unsure: boolean;
  /** Sends what is due again. */
  check: () => void;
}

function queueFor(client: QueryClient, planId: string): Queue {
  return planQueue<Queue>(client, planId, () => {
    const queue: Queue = {
      client,
      planId,
      tail: Promise.resolve(),
      waiting: [],
      due: [],
      confirmed: null,
      saved: false,
      unsure: false,
      check: () => void enqueue(queue, () => sendDue(queue)),
    };
    return queue;
  });
}

/** Someone signed out or in since: its answers are of someone else than who is here now. */
const forgotten = (queue: Queue) => queueFor(queue.client, queue.planId) !== queue;

/** The open screens. They hear what is not known (or known again), and what was not saved. */
type Listener = (queue: Queue, failure?: Failure) => void;
const screens = new Set<Listener>();

function listen(hear: Listener): () => void {
  screens.add(hear);
  return () => void screens.delete(hear);
}

function tell(queue: Queue, failure?: Failure) {
  for (const hear of screens) hear(queue, failure);
}

/** Put `work` at the end of the queue. The last one to finish says that the plan changed. */
function enqueue<T>(queue: Queue, work: () => Promise<T>): Promise<T> {
  const result = queue.tail.then(work);
  const tail = result
    .catch(() => undefined)
    .then(async () => {
      if (queue.tail !== tail || !queue.saved) return;
      queue.saved = false;
      await planChanged(queue.planId);
    });
  queue.tail = tail;
  return result;
}

/**
 * Resolves once every change made to the plan so far was sent (or given up) and what was worked
 * out from the plan before them counts as old. Without signal it does not wait for the answer.
 */
export async function planSettled(client: QueryClient, planId: string): Promise<void> {
  await queueFor(client, planId).tail;
}

/**
 * The server's plan with every change still waiting shown on top. If the newest revision is one of
 * them, the plan has it and those before it already.
 */
function showWithWaiting(queue: Queue, server: PlanOut) {
  if (forgotten(queue)) return;
  const has = queue.waiting.findIndex((change) => change.revisionId === server.revision_id);
  let document = server.document;
  for (const change of queue.waiting.slice(has + 1))
    document = workOut(change, document)?.document ?? document;
  queue.client.setQueryData(planQuery(queue.planId).queryKey, { ...server, document });
}

/** The server's newest plan is `plan`: one still being read is older, and must not follow it. */
function confirm(queue: Queue, plan: PlanOut) {
  if (forgotten(queue)) return;
  queue.confirmed = plan;
  queue.saved = true;
  void queue.client.cancelQueries({ queryKey: planQuery(queue.planId).queryKey, exact: true });
  showWithWaiting(queue, plan);
  void queue.client.invalidateQueries({ queryKey: revisionsQuery(queue.planId).queryKey });
}

/** No answer, one cut off, or a gateway's in its place: the server may have done what was asked. */
const answerLost = (error: unknown) =>
  !(error instanceof ApiErrorClass) ||
  isNetworkError(error) ||
  (error.code === "http_error" && error.status >= 500);

/**
 * The server looked at the request and did not do it, now or before. Others (429, 401, 500) are
 * certain only about the request they answer, not about the same one sent before it.
 */
const refusedForGood = (error: unknown) =>
  error instanceof ApiErrorClass && [404, 409, 422].includes(error.status);

/** Send one change until it is known what became of it. False when that cannot be known now. */
async function deliver(queue: Queue, change: Waiting): Promise<boolean> {
  const url = `/api/v1/plans/${queue.planId}`;
  const leave = () => {
    queue.waiting.splice(queue.waiting.indexOf(change), 1);
    queue.due.splice(queue.due.indexOf(change), 1);
  };
  const fail = (failure: Failure) => {
    leave();
    showWithWaiting(queue, queue.confirmed!);
    tell(queue, failure);
    change.settle(null);
    return true;
  };
  let sentAgain = change.maybeSaved;
  let elsewhere = false;
  while (!forgotten(queue)) {
    const base = queue.confirmed!; // set by `change`, before anything is sent
    const worked = workOut(change, base.document);
    if (!worked) return fail("plan.changed_elsewhere");
    const offline = !navigator.onLine;
    try {
      const plan = await api<PlanOut>(url, {
        method: "PATCH",
        json: {
          base_revision_id: base.revision_id,
          ops: worked.ops,
          revision_id: change.revisionId,
        },
      });
      if (forgotten(queue)) break;
      leave();
      confirm(queue, plan);
      // Undo is about this change, and `plan` may have later ones of another device.
      change.settle({ ...plan, revision_id: change.revisionId });
      return true;
    } catch (error) {
      if (answerLost(error)) {
        if (!change.maybeSaved && offline && !navigator.onLine) return fail("plan.save_offline");
        change.maybeSaved = true;
        if (sentAgain) return false;
        sentAgain = true;
        continue;
      }
      if (change.maybeSaved && !refusedForGood(error)) return false;
      if (!(error instanceof ApiErrorClass) || error.code !== "plan_changed")
        return fail("plan.save_failed");
      if (elsewhere) return fail("plan.changed_elsewhere");
      elsewhere = true;
      // Certain now: it was not saved, and one still on its way is for an old plan.
      change.maybeSaved = false;
      sentAgain = false;
    }
    if (forgotten(queue)) break;
    try {
      queue.confirmed = await api<PlanOut>(url);
    } catch (error) {
      return fail(answerLost(error) ? "plan.save_offline" : "plan.save_failed");
    }
  }
  leave();
  change.settle(null);
  return true;
}

/** Send the changes whose turn has come, in order, up to one of which nothing can be known now. */
async function sendDue(queue: Queue): Promise<void> {
  let known = true;
  while (known && queue.due.length > 0) known = await deliver(queue, queue.due[0]!);
  if (queue.unsure === !known) return;
  queue.unsure = !known;
  // Also while no screen of the plan is open.
  if (queue.unsure) window.addEventListener("online", queue.check);
  else window.removeEventListener("online", queue.check);
  tell(queue);
}

/** Undo one revision, and ask once more when the answer is lost: the server does it only once. */
async function askToUndo(queue: Queue, revisionId: string, mode: "only_this" | "restore_before") {
  const newId = crypto.randomUUID();
  const ask = () => undoRevision(queue.planId, revisionId, mode, newId);
  const offline = !navigator.onLine;
  try {
    return await ask();
  } catch (error) {
    const neverLeft = offline && !navigator.onLine;
    if (!answerLost(error) || neverLeft || forgotten(queue)) throw error;
  }
  try {
    return await ask();
  } catch (error) {
    throw refusedForGood(error) ? error : new ApiErrorClass(ANSWER_LOST, 0);
  }
}

export function usePlanMutation(planId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = useMemo(() => planQuery(planId).queryKey, [planId]);
  const [failure, setFailure] = useState<Failure | null>(null);

  const unsure = useSyncExternalStore(
    listen,
    () => queueFor(client, planId).unsure,
  );

  useEffect(
    () =>
      listen((queue, failed) => {
        // The first thing that went wrong is why the ones behind it did.
        if (failed && queue === queueFor(client, planId)) setFailure((now) => now ?? failed);
      }),
    [client, planId],
  );

  // A refetch of the plan (on mount, on focus) must not wipe out changes still waiting: cancel
  // one in flight when a change is made, and put the waiting changes back on top of any that
  // lands meanwhile. One that lands says that there is signal.
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        const queue = queueFor(client, planId);
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          !event.action.manual &&
          queue.waiting.length > 0 &&
          event.query.queryHash === hashKey(key)
        ) {
          showWithWaiting(queue, event.action.data as PlanOut);
          if (queue.unsure) queue.check();
        }
      }),
    [client, key, planId],
  );

  /**
   * Make a change. Resolves with the server's plan, whose revision is this change's, or null if it
   * was not saved; not before that is known. Null at once when it finds nothing to do.
   */
  const change = useCallback(
    (intent: PlanIntent): Promise<PlanOut | null> | null => {
      const queue = queueFor(client, planId);
      const current = client.getQueryData<PlanOut>(key);
      const ids: string[] = [];
      const worked = current && workOut({ intent, ids }, current.document);
      if (!worked) return null;
      if (queue.waiting.length === 0) queue.confirmed = current;
      void client.cancelQueries({ queryKey: key, exact: true });
      setFailure(null);
      return new Promise((settle) => {
        const revisionId = crypto.randomUUID();
        const entry: Waiting = { intent, ids, revisionId, maybeSaved: false, settle };
        queue.waiting.push(entry);
        client.setQueryData(key, { ...current, document: worked.document });
        void enqueue(queue, () => {
          queue.due.push(entry);
          return sendDue(queue);
        });
      });
    },
    [client, key, planId],
  );

  /**
   * Undo one revision, after every change before it. Rejects with the API's error, or with
   * ANSWER_LOST when it is not known whether it was undone.
   */
  const undo = useCallback(
    (revisionId: string, mode: "only_this" | "restore_before"): Promise<PlanOut> => {
      const queue = queueFor(client, planId);
      return enqueue(queue, async () => {
        await sendDue(queue);
        // Not before the changes made first. Nothing was asked, so nothing was undone.
        if (queue.unsure) throw new ApiErrorClass(NETWORK_ERROR, 0);
        const plan = await askToUndo(queue, revisionId, mode);
        confirm(queue, plan);
        return plan;
      });
    },
    [client, planId],
  );

  const dismissError = useCallback(() => setFailure(null), []);
  // What is not known stays said until it is known.
  const error = unsure ? t("plan.save_unknown") : failure && t(failure);
  return { change, undo, error, dismissError };
}
