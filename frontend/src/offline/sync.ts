// Sending the offline queue to the server (POST /api/v1/sync, spec §9.3).
//
// `syncNow()` reads what is pending, sends it in batches (a session before its sets, at most 500
// sets per request, the server's limit) and settles each item by the answer:
//
//   accepted                  -> synced (unless it was edited meanwhile: then it goes again)
//   health_consent_required   -> stored without its pain score: drop the pain score here too
//   id_conflict               -> the id is someone else's: give it a new id and send it again,
//                                once; a second conflict marks it failed (no loop)
//   unknown_session (a set)   -> the server lost its session (deleted there): send the session
//                                again, once, then the set
//   any other code            -> failed for good, shown by the badge
//
// A whole request refused as invalid (a 4xx other than 401/403/408/429, e.g. 422) is split in
// halves and sent again, down to the single item at fault, which is marked failed "invalid";
// everything else still goes. Only a network failure or a 5xx makes the syncer back off.
//
// Sending twice is safe: the server keeps one row per id and the newest `client_updated_at`.
//
// When it runs: when the browser comes online, when the app gets focus, after each "Set done",
// every 30 s while something is pending, and on start. If the network fails, it backs off
// exponentially from 2 s to 5 min, with jitter so phones that regain signal together do not
// all retry in the same second. Timers, randomness and ids are injected, so tests drive them.
import { api, ApiErrorClass, getQueryClient, ME_KEY, type Me } from "../api/client";
import type { components } from "../api/schema";
import { performedSnapshot } from "../features/workout/planOps";
import type { LoggedSet } from "../features/workout/workoutMachine";
import { kgString } from "../lib/units";
import { rememberUser, type SessionRecord, type SetRecord, type StoredWorkout } from "./db";
import {
  counts,
  isFinished,
  onQueueChange,
  pending,
  queueChanged,
  renameSession,
  renameSet,
  resendSession,
  settleSession,
  settleSet,
} from "./queue";
import { renameFinished } from "./today";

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
/** Rounds per run: a renamed or meanwhile-edited item goes again in the next round. */
const MAX_ROUNDS = 3;

// ---- From the device's records to the API's shapes

const iso = (ms: number) => new Date(ms).toISOString();

export function toSessionUpsert(state: StoredWorkout): SessionUpsert {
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
  };
}

export function toSetUpsert(set: LoggedSet, sessionId: string): SetUpsert {
  return {
    id: set.id,
    session_id: sessionId,
    item_id: set.itemId,
    section_id: set.sectionId,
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
  /** Runs before sending, once per run with something pending (the app: confirm the user). */
  ready?(): Promise<void>;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** 0 <= x < 1, for the jitter. */
  random(): number;
  newId(): string;
  /** After a run in which the server accepted a finished or fixed workout (`onSynced`). */
  synced?(): void;
}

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

export function createSyncer(deps: SyncDeps) {
  let failures = 0;
  let timer: unknown = null;
  let running: Promise<SyncOutcome> | null = null;
  let again = false;
  /** The network came back during the run: one more pass even if this one failed. */
  let retry = false;
  /** The server accepted part of a finished workout during this run. */
  let finishedAccepted = false;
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

    for (const { id, state } of batch.sessions) {
      const code = codes.get(id)?.[0] ?? null;
      if (accepted.has(id) && state.status === "finished") finishedAccepted = true;
      if (accepted.has(id)) await settleSession(id, state.sessionUpdatedAt, null);
      else if (code === "id_conflict") {
        const newId = deps.newId();
        if (await renameSession(id, newId)) {
          // The workout has its new id; a cache that could not be updated is not a failed sync.
          await renameFinished(id, newId).catch(() => undefined);
        }
      } else if (code) await settleSession(id, state.sessionUpdatedAt, code);
    }
    for (const { id, set, sessionId } of batch.sets) {
      const got = codes.get(id) ?? [];
      const sent = { stamp: set.updatedAt, sessionId };
      if (accepted.has(id)) {
        // A set of a finished workout: the workout was fixed.
        if (!finishedAccepted && (await isFinished(sessionId))) finishedAccepted = true;
        const dropPain = got.includes("health_consent_required");
        await settleSet(id, sent, { failed: null, dropPain });
      } else if (got.includes("id_conflict")) {
        await renameSet(id, deps.newId());
      } else if (got.includes("unknown_session") && (await resendSession(sessionId))) {
        // Left pending: it goes again in the next round, after its session.
      } else if (got.length > 0) {
        await settleSet(id, sent, { failed: got[0]!, dropPain: false });
      }
    }
  }

  /** Send everything pending; throws if the server could not be reached. */
  async function sendAll() {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let waiting = await pending();
      if (waiting.sessions.length === 0 && waiting.sets.length === 0) return;
      if (round === 0 && deps.ready) {
        await deps.ready();
        waiting = await pending(); // `ready` may have cleared another user's data
      }
      for (const batch of batches(waiting)) {
        await sendBatch(batch);
        queueChanged();
      }
    }
  }

  /** Send one batch; if the server refuses it as invalid, find the item at fault by halving. */
  async function sendBatch(batch: Batch): Promise<void> {
    let answer: SyncAnswer;
    try {
      answer = await deps.send({
        sessions: batch.sessions.map((r) => toSessionUpsert(r.state)),
        sets: batch.sets.map((r) => toSetUpsert(r.set, r.sessionId)),
      });
    } catch (error) {
      if (!isRefusal(error)) throw error;
      if (batch.sessions.length + batch.sets.length > 1) {
        for (const half of halves(batch)) await sendBatch(half);
        return;
      }
      const invalid = "invalid";
      for (const { id, state } of batch.sessions) {
        await settleSession(id, state.sessionUpdatedAt, invalid);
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
    try {
      await sendAll();
      failures = 0;
      reached = true;
    } catch {
      failures += 1;
      reached = false;
    }
    if (finishedAccepted) {
      finishedAccepted = false;
      deps.synced?.();
    }
    const left = await counts();
    publish({ ...left, stalled: !reached, unsaved: current.unsaved });
    if (!reached) wakeIn(backoffMs(failures, deps.random()));
    else if (left.pending > 0) wakeIn(POLL_MS);
    else cancelTimer();
    return { reached, ...left };
  }

  /**
   * A call while a run is going on joins it, and the run makes one more pass for it: up to the
   * moment the run ends, also in its last steps after sending (a fix saved on Finish just then
   * would otherwise wait for the 30 s poll). After a failed pass only `retryNow` asks for
   * another; any other call waits for the back-off.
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
      } while (again && (outcome.reached || retry));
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

export type Syncer = ReturnType<typeof createSyncer>;

/**
 * Before sending: ask who is signed in. That refreshes the CSRF token and, if another user has
 * signed in on this device, clears the previous user's data first (`rememberUser`). Signed out
 * (401) or offline: this throws, and the syncer waits as for any network failure.
 */
async function confirmUser(): Promise<void> {
  const me = await api<Me>("/api/v1/auth/me", { allowUnauthenticated: true });
  await rememberUser(me);
  getQueryClient().setQueryData(ME_KEY, me);
}

/**
 * The queries worked out from finished workouts on the server. Plans 3 and 4 add theirs here, so
 * one list says what a new, fixed or deleted workout makes stale.
 */
export const TRAINING_KEYS: readonly (readonly string[])[] = [["today"], ["prepare"], ["progress"]];

/** The server has a new, fixed or deleted workout: what it worked out from them is asked again. */
export async function onSynced(): Promise<void> {
  const client = getQueryClient();
  await Promise.all(TRAINING_KEYS.map((queryKey) => client.invalidateQueries({ queryKey })));
}

export const syncer = createSyncer({
  // No redirect to sign-in from a background request: a 401 just waits like a network failure.
  send: (body) =>
    api<SyncAnswer>("/api/v1/sync", { method: "POST", json: body, allowUnauthenticated: true }),
  ready: confirmUser,
  setTimer: (run, ms) => window.setTimeout(run, ms),
  clearTimer: (handle) => window.clearTimeout(handle as number),
  random: Math.random,
  newId: () => crypto.randomUUID(),
  synced: () => void onSynced(),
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
