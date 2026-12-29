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
//   wait. It is sent again by itself (5 s later, then less and less often), when signal or the
//   person comes back, when any screen reads the plan, and before the next change or undo. That is
//   the queue's own work: no screen of the plan has to be open. It is kept in memory only.
// - Certain without an answer: a change that never left this device (the browser is offline). And
//   when the server answers but goes on refusing to look (403, 500), its history says whether the
//   change is there, so that one change cannot hold the others for ever. Not in the first 30 s after
//   the last lost answer: that copy may still be on its way.
// - No request holds the queue, and Start with it, for ever: each has a time limit.
// - Rollback: on any failure the cache goes back to the newest plan the server gave, confirmed or
//   read by a screen since, with the changes still waiting in the queue on top.
// - Undo (a revision, from History or the "Removed …" note) joins the same queue: it waits for
//   the changes before it, and its answer becomes the confirmed plan the next change builds on.
// - One queue per plan (and query client), shared by every screen that edits it, so leaving the
//   editor for History while a change is still being sent keeps the order.
// - What was worked out from the plan (prepared workouts, the board, Today) is asked for again
//   once, when the queue is empty: a burst of quick changes ends in one round of requests.
import { hashKey, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { api, ApiErrorClass, fetchMe, isNetworkError, NETWORK_ERROR } from "../../api/client";
import { planQueue } from "../../api/planQueues";
import {
  planChanged,
  planQuery,
  type PlanOut,
  planTimeLimit,
  revisionsQuery,
  type RevisionSummary,
  type UndoneOut,
  undoRevision,
} from "../../api/queries";
import { applyOps, withIds, type PlanDocument, type PlanOp } from "./ops";

/** Ops for the plan as it is now. Called again whenever the plan under it has changed. */
export type PlanIntent = (doc: PlanDocument) => PlanOp[];

/** Thrown by `undo` when the server may have done it: its answer was lost, twice. */
export const ANSWER_LOST = "answer_lost";

/** While something is not known it is asked again after 5 s, then after twice as long, up to 60 s. */
const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60_000;
/** After a lost answer the request itself may arrive so much later. */
const STILL_ON_ITS_WAY_MS = 30_000;
/** So many refusals in a row to look at a change whose answer was lost, and the history is asked. */
const LASTING_REFUSALS = 3;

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
  /** When the last answer was lost, by `performance.now()`, which nobody sets back. */
  lostAt: number;
  /** Since then the server answered so many times without looking whether it has it. */
  refusals: number;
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

/** The queue: the tail of the promise chain, and the changes not yet confirmed (in order). */
interface Queue {
  client: QueryClient;
  planId: string;
  tail: Promise<unknown>;
  waiting: Waiting[];
  /** The first of `waiting`: those whose turn has come. More than one only behind a lost answer. */
  due: Waiting[];
  /** The newest plan the server confirmed: what the next change is made on. */
  confirmed: PlanOut | null;
  /**
   * One read by a screen since then: what a rollback shows. Changes are not made on it: it may have
   * the one that is sent again, which would then be worked out twice.
   */
  read: PlanOut | null;
  /** Something was saved since the figures worked out from the plan were last asked for. */
  saved: boolean;
  /** It is not known whether the first change was saved. */
  unsure: boolean;
  /** Why a change was not saved, until it is read or the next change is made. */
  failure: Failure | null;
  /** Sends what is due again. Resolves once that try is over. */
  check: () => Promise<void>;
  /** A check that has not begun yet: one is enough. */
  nextCheck: Promise<void> | null;
  /** The next try by itself: its timer, and how long the pause before it is. */
  timer: ReturnType<typeof setTimeout> | undefined;
  pause: number;
  /** Set while changes wait (see `watch`). */
  stopWatching: (() => void) | null;
  /** The person signed out: nothing of it may be sent or shown any more. */
  forget: () => void;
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
      read: null,
      saved: false,
      unsure: false,
      failure: null,
      check: () =>
        (queue.nextCheck ??= enqueue(queue, () => {
          queue.nextCheck = null;
          return sendDue(queue);
        })),
      nextCheck: null,
      timer: undefined,
      pause: FIRST_PAUSE_MS,
      stopWatching: null,
      forget: () => {
        stopWatching(queue);
        for (const change of queue.waiting) change.settle(null);
        queue.waiting = [];
        queue.due = [];
        queue.unsure = false;
        tell();
      },
    };
    return queue;
  });
}

/** Someone signed out or in since: its answers are of someone else than who is here now. */
const forgotten = (queue: Queue) => queueFor(queue.client, queue.planId) !== queue;

/** The open screens. They look again when a queue's `unsure` or `failure` changed. */
const screens = new Set<() => void>();

function listen(look: () => void): () => void {
  screens.add(look);
  return () => void screens.delete(look);
}

function tell() {
  for (const look of screens) look();
}

/**
 * From the first waiting change until none waits, whichever screen is open: a read of the plan (on
 * mount, on focus, by Today) must not wipe out the changes, so they are put back on top of it. And
 * what says that there may be signal again starts a check: such a read, `online`, and the return
 * to the app. One during a running try counts too: the check comes after it.
 */
function watch(queue: Queue) {
  const { client, planId } = queue;
  const hash = hashKey(planQuery(planId).queryKey);
  const again = () => {
    queue.pause = FIRST_PAUSE_MS;
    void queue.check();
  };
  const returned = () => {
    if (!document.hidden) again();
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      !event.action.manual &&
      event.query.queryHash === hash
    ) {
      queue.read = event.action.data as PlanOut;
      showWithWaiting(queue, queue.read);
      if (queue.unsure) again();
    }
  });
  window.addEventListener("online", again);
  document.addEventListener("visibilitychange", returned);
  queue.stopWatching = () => {
    unsubscribe();
    window.removeEventListener("online", again);
    document.removeEventListener("visibilitychange", returned);
    clearTimeout(queue.timer);
  };
}

function stopWatching(queue: Queue) {
  queue.stopWatching?.();
  queue.stopWatching = null;
}

/** Ask again after a pause. In the background nothing is asked: the return to the app does it. */
function checkLater(queue: Queue) {
  clearTimeout(queue.timer);
  queue.timer = setTimeout(() => {
    if (!document.hidden) void queue.check();
  }, queue.pause);
  queue.pause = Math.min(queue.pause * 2, LONGEST_PAUSE_MS);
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

/** The next change is made on `plan`, the newest: one still being read is older, and must not follow. */
function buildOn(queue: Queue, plan: PlanOut) {
  queue.confirmed = plan;
  queue.read = null;
  void queue.client.cancelQueries({ queryKey: planQuery(queue.planId).queryKey, exact: true });
}

/** The server saved something, and `plan` is what came of it. */
function confirm(queue: Queue, plan: PlanOut) {
  if (forgotten(queue)) return;
  buildOn(queue, plan);
  queue.saved = true;
  showWithWaiting(queue, plan);
  void queue.client.invalidateQueries({ queryKey: revisionsQuery(queue.planId).queryKey });
}

/**
 * The server's own answer. Not so when there was none, when it was cut off, or when it is a
 * gateway's: the server may have done what was asked.
 */
const answered = (error: unknown): error is ApiErrorClass =>
  error instanceof ApiErrorClass &&
  !isNetworkError(error) &&
  !(error.code === "http_error" && error.status >= 500);

/**
 * The server looked at the request and did not do it, now or before. Others (429, 401, 500) are
 * certain only about the request they answer, not about the same one sent before it.
 */
const refusedForGood = (error: unknown) =>
  error instanceof ApiErrorClass && [404, 409, 422].includes(error.status);

/**
 * The plan if its history has the change, else null. For a server that answers reads and goes on
 * refusing the change: what it refused is not in the plan, and what it did not is in the history.
 */
async function savedBefore(queue: Queue, change: Waiting): Promise<PlanOut | null> {
  const url = `/api/v1/plans/${queue.planId}`;
  const revisions = await api<RevisionSummary[]>(`${url}/revisions`, { signal: planTimeLimit() });
  const made = revisions.some(({ id }) => id === change.revisionId);
  return made ? api<PlanOut>(url, { signal: planTimeLimit() }) : null;
}

/** Send one change until it is known what became of it. False when that cannot be known now. */
async function deliver(queue: Queue, change: Waiting): Promise<boolean> {
  const url = `/api/v1/plans/${queue.planId}`;
  const leave = () => {
    queue.waiting = queue.waiting.filter((other) => other !== change);
    queue.due = queue.due.filter((other) => other !== change);
  };
  const succeed = (plan: PlanOut) => {
    leave();
    confirm(queue, plan);
    // Undo is about this change, and `plan` may have later ones of another device.
    change.settle({ ...plan, revision_id: change.revisionId });
    return true;
  };
  const fail = (failure: Failure) => {
    leave();
    // Not a plan deleted meanwhile: it would be back.
    if (queue.client.getQueryData(planQuery(queue.planId).queryKey))
      showWithWaiting(queue, queue.read ?? queue.confirmed!);
    // The first thing that went wrong is why the ones behind it did.
    queue.failure ??= failure;
    tell();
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
        signal: planTimeLimit(),
        json: {
          base_revision_id: base.revision_id,
          ops: worked.ops,
          revision_id: change.revisionId,
        },
      });
      if (forgotten(queue)) break;
      return succeed(plan);
    } catch (error) {
      if (forgotten(queue)) break;
      if (!answered(error)) {
        if (!change.maybeSaved && offline && !navigator.onLine) return fail("plan.save_offline");
        change.maybeSaved = true;
        change.lostAt = performance.now();
        change.refusals = 0;
        if (sentAgain) return false;
        sentAgain = true;
        continue;
      }
      if (change.maybeSaved && !refusedForGood(error)) {
        // The token may be an old one: the pause before the next try begins once the new one is
        // here, or did not come in time.
        if (error.code === "csrf_failed") await fetchMe(planTimeLimit()).catch(() => undefined);
        if (forgotten(queue)) break;
        change.refusals += 1;
        if (change.refusals < LASTING_REFUSALS) return false;
        if (performance.now() - change.lostAt < STILL_ON_ITS_WAY_MS) return false;
        try {
          const plan = await savedBefore(queue, change);
          if (forgotten(queue)) break;
          return plan ? succeed(plan) : fail("plan.save_failed");
        } catch {
          return false;
        }
      }
      if (error.code !== "plan_changed") return fail("plan.save_failed");
      if (elsewhere) return fail("plan.changed_elsewhere");
      elsewhere = true;
      // Certain now: it was not saved, and one still on its way is for an old plan.
      change.maybeSaved = false;
      sentAgain = false;
    }
    if (forgotten(queue)) break;
    try {
      const plan = await api<PlanOut>(url, { signal: planTimeLimit() });
      if (forgotten(queue)) break;
      buildOn(queue, plan);
    } catch (error) {
      return fail(answered(error) ? "plan.save_failed" : "plan.save_offline");
    }
  }
  leave();
  change.settle(null);
  return true;
}

/** Send the changes whose turn has come, in order, up to one of which nothing can be known now. */
async function sendDue(queue: Queue): Promise<void> {
  clearTimeout(queue.timer);
  let known = true;
  while (known && queue.due.length > 0) known = await deliver(queue, queue.due[0]!);
  if (!known) checkLater(queue);
  else queue.pause = FIRST_PAUSE_MS;
  if (queue.waiting.length === 0) stopWatching(queue);
  if (queue.unsure === !known) return;
  queue.unsure = !known;
  tell();
}

/** Undo one revision, and ask once more when the answer is lost: the server does it only once. */
async function askToUndo(
  queue: Queue,
  revisionId: string,
  mode: "only_this" | "restore_before",
  seen: string[],
) {
  const newId = crypto.randomUUID();
  const ask = async () => ({
    newId,
    plan: await undoRevision(queue.planId, revisionId, mode, newId, seen),
  });
  const offline = !navigator.onLine;
  try {
    return await ask();
  } catch (error) {
    const neverLeft = offline && !navigator.onLine;
    if (answered(error) || neverLeft || forgotten(queue)) throw error;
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
  const unsure = useSyncExternalStore(listen, () => queueFor(client, planId).unsure);
  const failure = useSyncExternalStore(listen, () => queueFor(client, planId).failure);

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
      if (queue.waiting.length === 0) buildOn(queue, current);
      else void client.cancelQueries({ queryKey: key, exact: true });
      queue.failure = null;
      tell();
      return new Promise((settle) => {
        const revisionId = crypto.randomUUID();
        const entry: Waiting = {
          intent,
          ids,
          revisionId,
          maybeSaved: false,
          lostAt: 0,
          refusals: 0,
          settle,
        };
        queue.waiting.push(entry);
        if (!queue.stopWatching) watch(queue);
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
   * Undo one revision, after every change before it. Resolves with the server's plan, whose
   * revision is this undo's. Rejects with the API's error, or with ANSWER_LOST when it is not known
   * whether it was undone. `seen`: see `undoRevision`.
   */
  const undo = useCallback(
    (
      revisionId: string,
      mode: "only_this" | "restore_before",
      seen: string[] = [],
    ): Promise<UndoneOut> => {
      const queue = queueFor(client, planId);
      return enqueue(queue, async () => {
        await sendDue(queue);
        // Not before the changes made first. Nothing was asked, so nothing was undone.
        if (queue.unsure) throw new ApiErrorClass(NETWORK_ERROR, 0);
        const { plan, newId } = await askToUndo(queue, revisionId, mode, seen);
        confirm(queue, plan);
        return { ...plan, revision_id: newId };
      });
    },
    [client, planId],
  );

  const dismissError = useCallback(() => {
    queueFor(client, planId).failure = null;
    tell();
  }, [client, planId]);
  const checkNow = useCallback(() => queueFor(client, planId).check(), [client, planId]);
  // What is not known stays said until it is known.
  const error = unsure ? t("plan.save_unknown") : failure && t(failure);
  return { change, undo, error, dismissError, unsure, checkNow };
}
