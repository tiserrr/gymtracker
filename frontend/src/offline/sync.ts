// Sending the offline queue to the server (POST /api/v1/sync, spec §9.3).
//
// `syncNow()` reads what is pending, sends it in batches (a session before its sets, at most 500
// sets per request, the server's limit) and settles each item by the answer:
//
//   accepted                  -> synced (unless it was edited meanwhile: then it goes again)
//   sessions                  -> what the server has now of each workout sent, also of one it was
//                                sent only a set of: another device may have finished it
//   health_consent_required   -> stored without its pain score: drop the pain score here too
//   id_conflict               -> the id is someone else's: give it a new id and send it again,
//                                once; a second conflict marks it failed (no loop)
//   unknown_session (a set)   -> the server lost its session (deleted there): send the session
//                                again, once, then the set. A set here without its workout
//                                (`saveAlone` in queue.ts) goes: no workout is sent for it
//   any other code            -> failed for good, shown by the badge
//
// A whole request refused as invalid (a 4xx other than 401/403/408/429, e.g. 422) is split in
// halves and sent again, down to the single item at fault, which is marked failed "invalid";
// everything else still goes. A network failure, a 5xx or one of those four makes the syncer back
// off and keep everything. After a 429 its next try on its own waits as long as the server asks.
//
// Workouts the user deleted (marks.ts) go first in a run, each with its own DELETE, and never in a
// sync. A run does one request at a time, so the DELETE leaves only once a sync that was under way
// has ended. 2xx or 404: done. A refusal: the workout is back, and goes with the rest. Anything
// else: it is sent again, after the same back-off. The rest of the run waits for them only briefly.
//
// Sending twice is safe: the server keeps one row per id and the newest `client_updated_at`.
//
// When it runs: when the browser comes online, when the app gets focus, after each "Set done",
// every 30 s while something is pending, and on start. If the network fails, it backs off
// exponentially from 2 s to 5 min, with jitter so phones that regain signal together do not
// all retry in the same second. Timers, randomness and ids are injected, so tests drive them.
import { api, ApiErrorClass, fetchMe, getQueryClient, ME_KEY } from "../api/client";
import { outdateProgress } from "../api/progress";
import type { components } from "../api/schema";
import i18n from "../i18n";
import { performedSnapshot } from "../features/workout/planOps";
import type { LoggedSet } from "../features/workout/workoutMachine";
import { showNotice } from "../lib/notices";
import { kgString } from "../lib/units";
import { outdateAsks } from "./asks";
import { ClearedMeanwhile, emptyings } from "./clearings";
import { rememberedUser, type SessionRecord, type SetRecord, type StoredWorkout } from "./db";
import { beingDeleted, deletedByUser, deletes } from "./marks";
import { belongsTo } from "./owner";
import {
  copyOf,
  counts,
  endDelete,
  inTurn,
  onQueueChange,
  pending,
  queueChanged,
  refuse,
  renameSession,
  renameSet,
  resendSession,
  sending,
  settleSet,
  type SentSession,
  undoDelete,
} from "./queue";
import { countEnded, hearOf, outdateExerciseList, refreshShown, renameFinished, unfold } from "./today";
import { clearUnsaved, holdOn } from "./unsaved";

type Schemas = components["schemas"];
export type SessionUpsert = Schemas["SessionUpsert"];
export type SetUpsert = Schemas["SetUpsert"];
export type SyncIn = Schemas["SyncIn"];
type SyncAnswer = Schemas["SyncResult"];

export const BATCH_SETS = 500;
export const BATCH_SESSIONS = 100;
export const POLL_MS = 30_000;
export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
/**
 * A DELETE that has to be the last word is sent once more this long after the first answer: time
 * enough for the server to handle a sync this phone gave up on.
 */
export const REPEAT_DELETE_MS = 60_000;
/**
 * How long a run waits for its deletes, all together, before it sends the rest. On a weak signal a
 * lost packet is sent again after about 1, 2 and 4 s: this lets a DELETE survive losing three.
 */
export const DELETES_MS = 8_000;
/** Rounds per run: a renamed or meanwhile-edited item goes again in the next round. */
const MAX_ROUNDS = 3;

// ---- From the device's records to the API's shapes

const iso = (ms: number) => new Date(ms).toISOString();

/** `reopens`: a person reopened it, or not; undefined: kept by a version that did not note it. */
export function toSessionUpsert(state: StoredWorkout, reopens?: boolean): SessionUpsert {
  const workout = state.prepared.session_template.workout;
  const started = state.startedAt ?? state.sessionUpdatedAt;
  return {
    id: state.sessionId,
    plan_id: state.planId,
    plan_revision_id: state.prepared.session_template.plan_revision_id,
    workout_id: workout.id,
    workout_name: workout.name,
    snapshot: performedSnapshot(state),
    status: state.status,
    started_at: iso(started),
    ended_at: state.endedAt === null ? null : iso(state.endedAt),
    predicted_s: state.prepared.prediction.total_s,
    client_updated_at: iso(Math.max(state.sessionUpdatedAt, started)),
    ...(state.status === "active" && reopens !== undefined && { reopens }),
  };
}

export function toSetUpsert(set: LoggedSet, sessionId: string): SetUpsert {
  return {
    id: set.id,
    session_id: sessionId,
    item_id: set.itemId,
    section_id: set.sectionId || null, // "" for a set the server has without one
    exercise_slug: set.slug,
    set_index: set.setIndex,
    kind: set.kind,
    side: set.side,
    weight_kg: set.kg === null ? null : kgString(set.kg),
    reps: set.reps,
    duration_s: set.duration_s,
    distance_m: set.distance_m,
    pain: set.pain,
    note: set.note,
    rest_taken_s: set.restTakenS,
    started_at: iso(set.startedAt),
    completed_at: iso(set.completedAt),
    deleted: set.removed,
    client_updated_at: iso(set.updatedAt),
  };
}

// ---- The syncer

export interface SyncDeps {
  send(body: SyncIn): Promise<SyncAnswer>;
  /** Delete this workout; any answer but 2xx throws. `giveUp`: nobody waits for it any more. */
  remove(sessionId: string, giveUp: AbortSignal): Promise<void>;
  /** Runs before sending, once per run with something pending (the app: confirm the user).
   * Returns the id of who is signed in: the run is theirs, and stops once they are not. */
  ready(): Promise<string>;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** 0 <= x < 1, for the jitter. */
  random(): number;
  newId(): string;
  /** After a run in which the server accepted a finished or fixed workout, or said that one is
   * gone (`onSynced`). */
  synced?(): void;
  /** What became of a delete. */
  deleted?(sessionId: string, end: DeleteEnd): void;
}

/** "refused": the workout is on this phone again; "not back yet": it could not be stored. */
export type DeleteEnd = "deleted" | "refused" | "refused, not back yet";

/** What the badge shows: counts, whether the last attempt failed to reach the server, and
 * whether the last change could not even be saved on this phone. */
export interface SyncStatus {
  pending: number;
  failed: number;
  stalled: boolean;
  unsaved: boolean;
}

export interface SyncOutcome {
  /** The server answered (false: no network, or it failed). */
  reached: boolean;
  pending: number;
  failed: number;
}

/** The wait after the n-th failure in a row: 2 s, 4 s, 8 s ... 5 min, give or take 20 %. */
export function backoffMs(failures: number, random: number): number {
  const nominal = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (failures - 1));
  const jittered = nominal * (0.8 + 0.4 * random);
  return Math.round(Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, jittered)));
}

interface Batch {
  sessions: SessionRecord[];
  sets: SetRecord[];
}

/** The server understood the request and refused it (not: offline, signed out, busy, broken). */
function isRefusal(error: unknown): boolean {
  if (!(error instanceof ApiErrorClass)) return false;
  return error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status);
}

function halves({ sessions, sets }: Batch): Batch[] {
  const items = [...sessions.map((s) => ({ s })), ...sets.map((t) => ({ t }))];
  const middle = Math.ceil(items.length / 2);
  return [items.slice(0, middle), items.slice(middle)].map((part) => ({
    sessions: part.flatMap((i) => ("s" in i ? [i.s] : [])),
    sets: part.flatMap((i) => ("t" in i ? [i.t] : [])),
  }));
}

/** Sessions first (100 per request), then sets (500 per request) with the last sessions. */
function batches({ sessions, sets }: Batch): Batch[] {
  const out: Batch[] = [];
  let s = 0;
  let t = 0;
  while (s < sessions.length || t < sets.length) {
    const batch: Batch = { sessions: sessions.slice(s, s + BATCH_SESSIONS), sets: [] };
    s += batch.sessions.length;
    if (s >= sessions.length) {
      batch.sets = sets.slice(t, t + BATCH_SETS);
      t += batch.sets.length;
    }
    out.push(batch);
  }
  return out;
}

const versionOf = ({ state, reopened }: SessionRecord): SentSession => ({
  stamp: state.sessionUpdatedAt,
  reopens: state.status === "active" && reopened !== false,
});

/** Refused for good. If that was a reopening, the workout is finished again, and counted. */
const refuseForGood = (id: string, stamp: number, code: string) =>
  inTurn(async () => countEnded(await refuse(id, stamp, code)));

export function createSyncer(deps: SyncDeps) {
  let failures = 0;
  let timer: unknown = null;
  let running: Promise<SyncOutcome> | null = null;
  let again = false;
  /** The network came back during the run: one more pass even if this one failed. */
  let retry = false;
  /** The server accepted part of a finished workout during this run, or no longer has one. */
  let figuresChanged = false;
  /** Everything went but a delete: a sync asked for meanwhile need not wait for the back-off. */
  let onlyDeletesLeft = false;
  /** The longest wait (ms) the server asked for in this pass, with a 429. */
  let askedToWait = 0;
  /** Deletes that got no answer, the latest last. */
  const unanswered = new Set<string>();
  let current: SyncStatus = { pending: 0, failed: 0, stalled: false, unsaved: false };
  const listeners = new Set<() => void>();

  function publish(next: SyncStatus) {
    if (
      next.pending === current.pending &&
      next.failed === current.failed &&
      next.stalled === current.stalled &&
      next.unsaved === current.unsaved
    ) {
      return;
    }
    current = next;
    for (const listener of listeners) listener();
  }

  function cancelTimer() {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  }

  function noteWait(error: unknown) {
    if (error instanceof ApiErrorClass) askedToWait = Math.max(askedToWait, error.retryAfterMs ?? 0);
  }

  function wakeIn(ms: number) {
    cancelTimer();
    timer = deps.setTimer(() => {
      timer = null;
      void syncNow();
    }, ms);
  }

  async function settle(batch: Batch, answer: SyncAnswer) {
    const accepted = new Set(answer.accepted_ids);
    const codes = new Map<string, string[]>();
    for (const r of answer.rejected) codes.set(r.id, [...(codes.get(r.id) ?? []), r.code]);

    // The status is the server's word, not what was sent: finished elsewhere, it stays so.
    for (const { id, status, ended_at } of answer.sessions) {
      const sent = accepted.has(id) ? batch.sessions.find((r) => r.id === id) : undefined;
      if (status !== "active") figuresChanged = true;
      await inTurn(() => hearOf(id, copyOf({ status, ended_at }), sent && versionOf(sent)));
    }
    for (const { id, state } of batch.sessions) {
      const code = codes.get(id)?.[0] ?? null;
      if (accepted.has(id)) continue;
      if (code === "id_conflict") {
        const newId = deps.newId();
        if (await renameSession(id, newId)) {
          // The workout has its new id; a cache that could not be updated is not a failed sync.
          await renameFinished(id, newId).catch(() => undefined);
        }
      } else if (code) await refuseForGood(id, state.sessionUpdatedAt, code);
    }
    for (const { id, set, sessionId } of batch.sets) {
      const got = codes.get(id) ?? [];
      const sent = { stamp: set.updatedAt, sessionId };
      if (accepted.has(id)) {
        const dropPain = got.includes("health_consent_required");
        await settleSet(id, sent, { failed: null, dropPain });
      } else if (got.includes("id_conflict")) {
        await renameSet(id, deps.newId());
      } else if (got.includes("unknown_session") && (await resendSession(sessionId))) {
        // Left pending: it goes again in the next round, after its session.
      } else if (got.length > 0) {
        const gone = await settleSet(id, sent, { failed: got[0]!, dropPain: false });
        // Deleted on another device: no figure counts it any more, and its open sheet says so.
        if (gone) figuresChanged = true;
      }
    }
  }

  /** The deletes to send now: not answered yet, or due to be sent once more. */
  const deletesDue = async () =>
    (await deletes()).filter(({ repeatAt }) => repeatAt === null || repeatAt <= Date.now());

  /** `deps.remove`, given up after `ms`: that is no answer, whatever the server does with it. */
  async function removeWithin(id: string, ms: number): Promise<void> {
    const giveUp = new AbortController();
    let timeUp: unknown;
    const late = new Promise<never>((_, reject) => {
      timeUp = deps.setTimer(() => {
        giveUp.abort();
        reject(new Error("no answer in time"));
      }, ms);
    });
    try {
      await Promise.race([deps.remove(id, giveUp.signal), late]);
    } finally {
      deps.clearTimer(timeUp);
    }
  }

  /**
   * Send the deletes `user` asked for; returns whether all of them are settled. The other workouts
   * wait for this, so it takes `DELETES_MS` at most, and ends at the first that gets no answer:
   * the next would hardly fare better. Those left go in the next run, the unanswered one last.
   */
  async function sendDeletes(user: string): Promise<boolean> {
    let settled = true;
    const until = Date.now() + DELETES_MS;
    const turn = ({ id }: { id: string }) => [...unanswered].indexOf(id);
    for (const { id } of (await deletesDue()).sort((a, b) => turn(a) - turn(b))) {
      // Looked at again before each: signing out may have cleared it, or another tab ended it.
      const due = (await deletesDue()).find((d) => d.id === id);
      if (!due || !belongsTo(due.owner, user)) continue;
      const left = until - Date.now();
      if (left <= 0) return false;
      unanswered.delete(id);
      let refused = false;
      try {
        await removeWithin(id, left);
      } catch (error) {
        const gone = error instanceof ApiErrorClass && error.status === 404;
        if (!gone && !isRefusal(error)) {
          settled = false;
          noteWait(error);
          unanswered.add(id);
          if (error instanceof ApiErrorClass && error.status > 0) continue; // busy, broken
          return false;
        }
        // Once the server has confirmed it there is nothing here to put back.
        refused = !gone && due.repeatAt === null;
      }
      try {
        await (refused ? putBack(id) : forget(id));
        deps.deleted?.(id, refused ? "refused" : "deleted");
      } catch {
        // This phone could not note the answer (storage full). The workout is still in its mark,
        // and the DELETE is sent again.
        settled = false;
        if (refused) deps.deleted?.(id, "refused, not back yet");
      }
      queueChanged();
    }
    return settled;
  }

  async function forget(id: string) {
    outdateAsks();
    // In one turn: a save in between would count it again.
    const ids = await inTurn(async () => {
      const all = await endDelete(id, Date.now() + REPEAT_DELETE_MS);
      // It is deleted; a kept answer that could not be updated is not a failed delete.
      if (all.length > 0) await unfold(id).catch(() => undefined);
      return all;
    });
    // Nothing of it is "unsaved" any more, nor a change asked for meanwhile, refused just now.
    await inTurn(async () => clearUnsaved(...ids));
  }

  async function putBack(id: string) {
    const ids = await inTurn(() => undoDelete(id));
    await inTurn(async () => holdOn(ids));
    await refreshShown().catch(() => undefined);
  }

  /** Send everything pending; throws if the server could not be reached. */
  async function sendAll() {
    let settled = true;
    let user = "";
    let since = 0;
    /** What was read is of who the run started for: not to be sent once they are not signed in. */
    const stillTheirs = async () => {
      const now = (await rememberedUser())?.id;
      if (!belongsTo(user, now) || since !== emptyings()) throw new ClearedMeanwhile();
    };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let waiting = await pending();
      const leaving = round === 0 ? await deletesDue() : [];
      if (waiting.sessions.length + waiting.sets.length + leaving.length === 0) break;
      if (round === 0) {
        user = await deps.ready();
        since = emptyings();
        settled = await sendDeletes(user);
        // `ready` may have cleared another user's data, and a refused delete is back.
        waiting = await pending();
      }
      for (const batch of batches(waiting)) {
        await sendBatch(batch, stillTheirs);
        queueChanged();
      }
    }
    if (!settled) {
      onlyDeletesLeft = true;
      throw new Error("a delete is not settled");
    }
  }

  /** Send one batch; if the server refuses it as invalid, find the item at fault by halving. */
  async function sendBatch(read: Batch, stillTheirs: () => Promise<void>): Promise<void> {
    // The user may have deleted a workout since this was read.
    const gone = await deletedByUser();
    const batch: Batch = {
      sessions: read.sessions.filter((r) => !gone.has(r.id)),
      sets: read.sets.filter((r) => !gone.has(r.sessionId)),
    };
    if (batch.sessions.length + batch.sets.length === 0) return;
    for (const { id, reopened } of batch.sessions) {
      if (reopened) await sending(id).catch(() => undefined); // storage full: it still goes
    }
    await stillTheirs();
    let answer: SyncAnswer;
    try {
      answer = await deps.send({
        sessions: batch.sessions.map((r) => toSessionUpsert(r.state, r.reopened && true)),
        sets: batch.sets.map((r) => toSetUpsert(r.set, r.sessionId)),
      });
    } catch (error) {
      if (!isRefusal(error)) throw error;
      if (batch.sessions.length + batch.sets.length > 1) {
        for (const half of halves(batch)) await sendBatch(half, stillTheirs);
        return;
      }
      const invalid = "invalid";
      for (const { id, state } of batch.sessions) {
        await refuseForGood(id, state.sessionUpdatedAt, invalid);
      }
      for (const { id, set, sessionId } of batch.sets) {
        const sent = { stamp: set.updatedAt, sessionId };
        await settleSet(id, sent, { failed: invalid, dropPain: false });
      }
      return;
    }
    await settle(batch, answer);
  }

  /** One pass: send what waits, then settle the counts, the badge and the next wake-up. */
  async function pass(): Promise<SyncOutcome> {
    let reached: boolean;
    askedToWait = 0;
    // This is the try it was waiting for; the next one is set at the end. Going off during a slow
    // pass, it would ask for one more.
    cancelTimer();
    onlyDeletesLeft = false;
    try {
      await sendAll();
      failures = 0;
      reached = true;
    } catch (error) {
      // The person changed: nothing more goes for the one before, and that is no failure.
      reached = error instanceof ClearedMeanwhile;
      failures = reached ? 0 : failures + 1;
      noteWait(error);
    }
    if (figuresChanged) {
      figuresChanged = false;
      deps.synced?.();
    }
    const left = await counts();
    publish({ ...left, stalled: !reached, unsaved: current.unsaved });
    if (!reached) {
      wakeIn(Math.max(backoffMs(failures, deps.random()), Math.min(askedToWait, BACKOFF_MAX_MS)));
    } else if (left.pending > 0 || (await beingDeleted()).size > 0) wakeIn(POLL_MS);
    return { reached, ...left };
  }

  /**
   * A call while a run is going on joins it, and the run makes one more pass for it: up to the
   * moment the run ends, also in its last steps after sending (a fix saved on Finish just then
   * would otherwise wait for the 30 s poll). After a failed pass only `retryNow` asks for
   * another; any other call waits for the back-off, unless only a delete was left over.
   */
  function syncNow(): Promise<SyncOutcome> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let outcome: SyncOutcome;
      do {
        again = false;
        retry = false;
        outcome = await pass();
      } while (again && (outcome.reached || retry || onlyDeletesLeft));
      running = null;
      return outcome;
    })();
    return running;
  }

  return {
    syncNow,
    /** Something was queued: make sure it goes within 30 s, and refresh the counts. */
    nudge() {
      if (timer === null && running === null) wakeIn(POLL_MS);
      void counts().then((c) => publish({ ...current, ...c }));
    },
    /** Whether the last change was saved on this phone (IndexedDB can fail: full, blocked). */
    saved(ok: boolean) {
      publish({ ...current, unsaved: !ok });
    },
    /** The network is back: forget the back-off and try now. */
    retryNow() {
      failures = 0;
      retry = true;
      return syncNow();
    },
    /** Signed out: stop and forget the counts. */
    reset() {
      cancelTimer();
      failures = 0;
      unanswered.clear();
      publish({ pending: 0, failed: 0, stalled: false, unsaved: false });
    },
    status: (): SyncStatus => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** What the server works out from finished workouts, beside Progress: a new, fixed or deleted one
 * makes it stale. A late answer to these is known by `asks.ts`; one of Progress is dropped. */
export const TRAINING_KEYS: readonly (readonly string[])[] = [["today"], ["prepare"]];

/** The server has a new, fixed or deleted workout: what it worked out from them is asked again. */
export async function onSynced(): Promise<void> {
  const client = getQueryClient();
  await Promise.all([
    ...TRAINING_KEYS.map((queryKey) => client.invalidateQueries({ queryKey })),
    outdateExerciseList(),
    outdateProgress(client).then(({ asked }) => asked),
  ]);
}

/**
 * A deleted workout is gone from the server, or refused. Today cannot say what this day is without
 * it: that is asked now, not when Today opens. "Last time", suggestions and progress are all
 * computed from it as well, and it may be the one Today offers to resume.
 */
export function onDeleted(): void {
  const client = getQueryClient();
  for (const queryKey of [...TRAINING_KEYS, ["local-workout"]]) {
    const refetchType = queryKey[0] === "today" ? "all" : "active";
    void client.invalidateQueries({ queryKey, refetchType });
  }
  void outdateExerciseList();
  void outdateProgress(client);
}

export type DeleteAnswer = "deleted" | "refused" | "waiting";
/** Those still waiting for the answer to their delete, by session id: they say a refusal. */
const asking = new Map<string, (answer: DeleteAnswer) => void>();

/**
 * Send a delete just asked for (`startDelete`), now. "waiting": no definite answer within
 * `patience`; it is sent until there is one, and a note then says if it was refused.
 */
export async function sendDelete(id: string, patience: number): Promise<DeleteAnswer> {
  let timer: number | undefined;
  const answer = await new Promise<DeleteAnswer>((resolve) => {
    asking.set(id, resolve);
    timer = window.setTimeout(() => resolve("waiting"), patience);
    // The user asked for it: not held up by the back-off of an earlier failure.
    const ended = () => resolve("waiting");
    syncer.retryNow().then(ended, ended);
  });
  window.clearTimeout(timer);
  asking.delete(id);
  return answer;
}

export const syncer = createSyncer({
  // No redirect to sign-in from a background request: a 401 just waits like a network failure.
  send: (body) =>
    api<SyncAnswer>("/api/v1/sync", { method: "POST", json: body, allowUnauthenticated: true }),
  remove: (id, signal) =>
    api<void>(`/api/v1/sessions/${id}`, { method: "DELETE", allowUnauthenticated: true, signal }),
  // This refreshes the CSRF token and, if another user has signed in on this device, clears the
  // previous user's data first (`rememberUser`). Signed out (401) or offline: it throws, and the
  // syncer waits as for any network failure.
  ready: async () => (await fetchMe()).id,
  setTimer: (run, ms) => window.setTimeout(run, ms),
  clearTimer: (handle) => window.clearTimeout(handle as number),
  random: Math.random,
  newId: () => crypto.randomUUID(),
  synced: () => void onSynced(),
  deleted: (id, end) => {
    if (end !== "refused, not back yet") onDeleted();
    const answer = asking.get(id);
    if (answer) answer(end === "deleted" ? "deleted" : "refused");
    // Said when it is really here again.
    else if (end === "refused") showNotice({ message: i18n.t("delete.workout_refused") });
  },
});

export const syncNow = () => syncer.syncNow();

/** Wire the triggers for the app's lifetime; returns a function that unwires them. */
export function startBackgroundSync(): () => void {
  const onOnline = () => {
    // `Me` read while offline has no CSRF token: fetch it again for the screens.
    void getQueryClient().invalidateQueries({ queryKey: ME_KEY });
    void syncer.retryNow();
  };
  const onFocus = () => void syncer.syncNow();
  const onVisible = () => {
    if (document.visibilityState === "visible") void syncer.syncNow();
  };
  window.addEventListener("online", onOnline);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  const stopListening = onQueueChange(() => syncer.nudge());
  void syncer.syncNow();
  return () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
    stopListening();
    syncer.reset();
  };
}
