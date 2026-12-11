// Getting logged sets to the server (ruling R6: a thin adapter until Task 16's offline queue).
//
// `persist(write)` remembers the newest version of each session or set by id and sends what is
// waiting in one POST /sync, one request at a time, in order (a session before its sets). If the
// request fails (no signal), everything stays waiting and goes with the next write or the next
// `flush()` (the workout screen flushes when the browser says it is online again). The server de-duplicates by id with
// last-write-wins on `client_updated_at`, so sending something twice is harmless.
//
// Answers: an accepted id is forgotten, unless a newer version was written meanwhile. A rejected
// one is forgotten too: resending cannot fix it (an id that is not ours, a plan that is gone).
// `health_consent_required` arrives with the id also accepted: stored, without the pain score.
// Task 16 replaces this with an IndexedDB queue that also survives closing the app.
import { api } from "../../api/client";
import type { components } from "../../api/schema";
import { kgString } from "../../lib/units";
import { performedSnapshot } from "./planOps";
import type { LoggedSet, WorkoutState } from "./workoutMachine";

type Schemas = components["schemas"];
export type SessionUpsert = Schemas["SessionUpsert"];
export type SetUpsert = Schemas["SetUpsert"];
export type SyncIn = Schemas["SyncIn"];
export type SyncResult = Schemas["SyncResult"];

export type Write = { kind: "session"; session: SessionUpsert } | { kind: "set"; set: SetUpsert };

export interface Persister {
  persist(write: Write): void;
  /** Send what is waiting; true when nothing is left waiting. */
  flush(): Promise<boolean>;
  waiting(): number;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function toSessionUpsert(state: WorkoutState): SessionUpsert {
  const workout = state.prepared.session_template.workout;
  const started = state.startedAt ?? Date.now();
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
    deleted: false,
    client_updated_at: iso(set.updatedAt),
  };
}

const postSync = (body: SyncIn) => api<SyncResult>("/api/v1/sync", { method: "POST", json: body });

export function createSyncPersister(
  send: (body: SyncIn) => Promise<SyncResult> = postSync,
): Persister {
  const sessions = new Map<string, SessionUpsert>();
  const sets = new Map<string, SetUpsert>();
  let running: Promise<boolean> | null = null;
  let again = false;

  async function sendOnce(): Promise<boolean> {
    if (sessions.size === 0 && sets.size === 0) return true;
    const sent = { sessions: [...sessions.values()], sets: [...sets.values()] };
    let result: SyncResult;
    try {
      result = await send(sent);
    } catch {
      return false; // offline or server trouble: keep everything for the next try
    }
    const answered = new Set([...result.accepted_ids, ...result.rejected.map((r) => r.id)]);
    // Forget only what was sent: a newer write made meanwhile is a different object.
    for (const session of sent.sessions) {
      if (answered.has(session.id) && sessions.get(session.id) === session)
        sessions.delete(session.id);
    }
    for (const set of sent.sets) {
      if (answered.has(set.id) && sets.get(set.id) === set) sets.delete(set.id);
    }
    return sessions.size === 0 && sets.size === 0;
  }

  function flush(): Promise<boolean> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let ok: boolean;
      do {
        again = false;
        ok = await sendOnce();
      } while (ok && again);
      running = null;
      return ok;
    })();
    return running;
  }

  return {
    persist(write) {
      if (write.kind === "session") sessions.set(write.session.id, write.session);
      else sets.set(write.set.id, write.set);
      void flush();
    },
    flush,
    waiting: () => sessions.size + sets.size,
  };
}
