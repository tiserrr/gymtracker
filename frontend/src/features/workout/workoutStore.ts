// Where a workout in progress lives between page loads, and how it is rebuilt.
//
// 1. This device: the reducer state is saved to localStorage after every change, so a reload or
//    a closed tab resumes exactly where it was (rest timer included). Task 16 moves this into
//    IndexedDB together with the offline queue.
// 2. Another device, or cleared storage: the session is read back from the server
//    (GET /sessions/{id}), its workout prepared again, and the logged sets matched onto it.
import { api, getQueryClient } from "../../api/client";
import { prepareQuery } from "../../api/queries";
import { createSyncPersister, type Persister, toSessionUpsert, toSetUpsert } from "./syncAdapter";
import type { components } from "../../api/schema";
import {
  blockSteps,
  createWorkout,
  type LoggedSet,
  type Member,
  type PreparedWorkout,
  reduce,
  settle,
  stepKey,
  type WorkoutState,
} from "./workoutMachine";

type SessionDetail = components["schemas"]["SessionDetail"];
type SetOut = components["schemas"]["SetOut"];

const PREFIX = "gt.workout.";
/** Bump when WorkoutState changes shape, so an old saved copy is rebuilt instead of misread. */
const VERSION = 1;

export function saveLocal(state: WorkoutState): void {
  try {
    localStorage.setItem(PREFIX + state.sessionId, JSON.stringify({ version: VERSION, state }));
  } catch {
    // Storage full or blocked: the server copy still lets the workout resume.
  }
}

export function loadLocal(sessionId: string): WorkoutState | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFIX + sessionId) ?? "null") as {
      version: number;
      state: WorkoutState;
    } | null;
    return saved?.version === VERSION ? saved.state : null;
  } catch {
    return null;
  }
}

export function clearLocal(sessionId: string): void {
  localStorage.removeItem(PREFIX + sessionId);
}

/** Every workout this device still holds: unfinished ones, and finished ones not yet synced. */
export function listLocal(): WorkoutState[] {
  const found: WorkoutState[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const state = loadLocal(key.slice(PREFIX.length));
    if (state) found.push(state);
  }
  return found;
}

/**
 * Send finished workouts that never reached the server (finished offline, then "Done"), and
 * forget each once the server has it. True when nothing is left waiting.
 */
export async function resendFinished(
  persister: Persister = createSyncPersister(),
): Promise<boolean> {
  const finished = listLocal().filter((state) => state.status === "finished");
  if (finished.length === 0) return true;
  for (const state of finished) {
    persister.persist({ kind: "session", session: toSessionUpsert(state) });
    for (const set of Object.values(state.sets)) {
      persister.persist({ kind: "set", set: toSetUpsert(set, state.sessionId) });
    }
  }
  const sent = await persister.flush();
  if (sent) for (const state of finished) clearLocal(state.sessionId);
  return sent;
}

/** A new workout, started now. */
export function startWorkout(
  sessionId: string,
  planId: string,
  prepared: PreparedWorkout,
): WorkoutState {
  return reduce(createWorkout({ sessionId, planId, prepared }), { type: "START" }, Date.now());
}

function fromServer(set: SetOut, stepKeyFound: string | null): LoggedSet {
  const ms = (value: string) => new Date(value).getTime();
  return {
    id: set.id,
    stepKey: stepKeyFound,
    itemId: set.item_id,
    sectionId: set.section_id ?? "",
    slug: set.exercise_slug,
    setIndex: set.set_index,
    kind: set.kind === "warmup" ? "warmup" : "working",
    side: set.side === "left" || set.side === "right" ? set.side : null,
    kg: set.weight_kg,
    reps: set.reps,
    duration_s: set.duration_s,
    distance_m: set.distance_m,
    pain: set.pain,
    note: set.note,
    restTakenS: set.rest_taken_s,
    startedAt: ms(set.started_at),
    completedAt: ms(set.completed_at),
    updatedAt: ms(set.client_updated_at),
  };
}

function swappedTo(prepared: PreparedWorkout, exercise: Member, slug: string): Member {
  const substitute = prepared.items[exercise.preparedIndex]?.substitutes.find(
    (s) => s.slug === slug,
  );
  return {
    ...exercise,
    slug,
    name: substitute?.name ?? slug,
    measure: substitute?.measure ?? exercise.measure,
  };
}

/** A freshly prepared workout with the session's logged sets put back onto its steps. */
export function restoreSession(detail: SessionDetail, prepared: PreparedWorkout): WorkoutState {
  const base = createWorkout({ sessionId: detail.id, planId: detail.plan_id, prepared });
  // Where each (item, kind, position, side) is in the workout, and which exercise is there.
  const steps = new Map<string, { key: string; blockIndex: number; memberIndex: number }>();
  base.blocks.forEach((block, itemIndex) => {
    for (const cursor of blockSteps(block, itemIndex)) {
      const exercise = block.members[cursor.memberIndex]!;
      const set = exercise.sets[cursor.setIndex]!;
      steps.set(`${exercise.itemId}/${set.kind}/${set.index}/${cursor.side ?? ""}`, {
        key: stepKey(set, cursor.side),
        blockIndex: itemIndex,
        memberIndex: cursor.memberIndex,
      });
    }
  });

  let blocks = base.blocks;
  const sets: Record<string, LoggedSet> = {};
  for (const set of detail.sets) {
    const step = steps.get(`${set.item_id}/${set.kind}/${set.set_index}/${set.side ?? ""}`);
    sets[set.id] = fromServer(set, step?.key ?? null);
    const exercise = step ? blocks[step.blockIndex]!.members[step.memberIndex]! : undefined;
    if (step && exercise && exercise.slug !== set.exercise_slug) {
      // Swapped during the session: the rest of the exercise continues with the swap.
      blocks = blocks.map((block, i) =>
        i !== step.blockIndex
          ? block
          : {
              ...block,
              members: block.members.map((m, mi) =>
                mi === step.memberIndex ? swappedTo(prepared, m, set.exercise_slug) : m,
              ),
            },
      );
    }
  }

  const last = Object.values(sets).sort((a, b) => b.completedAt - a.completedAt)[0];
  const startedAt = new Date(detail.started_at).getTime();
  const restored: WorkoutState = {
    ...base,
    blocks,
    sets,
    startedAt,
    liftStartedAt: Date.now(),
    lastSetId: last?.id ?? null,
    sessionUpdatedAt: new Date(detail.client_updated_at).getTime(),
  };
  // TODO(Task 16): plan edits made during the session (skips, added sets, moves) are not on the
  // server, so a workout resumed on another device starts from the plan again for those.
  // Recompute the cursor (and the "done" phase) the same way every event does.
  const settled = settle(restored, Date.now());
  if (detail.status !== "active") {
    const ended = detail.ended_at ? new Date(detail.ended_at).getTime() : Date.now();
    return { ...settled, status: "finished", phase: "done", cursor: null, endedAt: ended };
  }
  return settled;
}

/** This device's copy, else the server's. */
export async function loadWorkout(sessionId: string): Promise<WorkoutState> {
  const local = loadLocal(sessionId);
  if (local) return local;
  const detail = await api<SessionDetail>(`/api/v1/sessions/${sessionId}`);
  if (!detail.plan_id) throw new Error("session without a plan cannot be resumed");
  const prepared = await getQueryClient().fetchQuery({
    ...prepareQuery(detail.plan_id, detail.workout_id),
    staleTime: 0,
  });
  return restoreSession(detail, prepared);
}
