// Where a workout in progress lives between page loads, and how it is rebuilt.
//
// 1. This device: every change is saved to the offline queue in IndexedDB (offline/queue.ts), so
//    a reload, a closed tab or a day without signal resumes exactly where it was, with skips,
//    moves, added sets and the rest timer. The queue also sends it to the server.
// 2. Another device, or cleared storage: the session is read back from the server
//    (GET /sessions/{id}), its workout prepared again, and the logged sets matched onto it.
import { api, ApiErrorClass, getQueryClient, ME_KEY, type Me, NETWORK_ERROR } from "../../api/client";
import { askedFor, prepareQuery } from "../../api/queries";
import type { components } from "../../api/schema";
import { unknownAsk } from "../../offline/asks";
import { clearings, emptyings } from "../../offline/clearings";
import {
  cachedPrepared,
  cachePrepared,
  LEGACY_WORKOUT_PREFIX,
  rememberedUser,
} from "../../offline/db";
import { beingDeleted, deletedHere, onServerAgain, WorkoutDeleted } from "../../offline/marks";
import {
  currentSessionId,
  forgetIfSent,
  inTurn,
  listWorkouts,
  loadSession,
  saveFetched,
  saveUpgraded,
  saveWorkout,
  sessionSent,
} from "../../offline/queue";
import { syncer } from "../../offline/sync";
import {
  finishedWorkouts,
  foldFinished,
  refreshShown,
  unfold,
  upgradeToday,
} from "../../offline/today";
import {
  clearUnsaved,
  countUnsaved,
  heldFor,
  hold,
  isHeld,
  onUnsavedChange,
  saveEnded,
  toRetry,
  type Unsaved,
} from "../../offline/unsaved";
import {
  blockSteps,
  carryForward,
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

// ---- Saving

// The sync status says whether anything at all is unsaved, for every screen outside a workout; the
// workout screen asks for its own workout (`useUnsaved`).
onUnsavedChange(() => {
  syncer.saved(countUnsaved() === 0);
  if (countUnsaved() === 0) stopRetrying();
  else retryLater(); // also what was held back for a delete the server then refused
});

const signedIn = () => getQueryClient().getQueryData<Me | null>(ME_KEY)?.id;

/**
 * Save a change: the workout's state and each set that changed (all of them when `before` is
 * null), in one go and after the saves before it. A finished workout (or one reopened) is then
 * folded into the kept prepared workouts, Today and its board.
 *
 * If it cannot be saved this throws, but the change is not lost: it stays held (offline/unsaved.ts)
 * and is tried again. The next save, a new one or a try, then writes what this one could not: a
 * save that works leaves nothing out.
 */
export function saveChange(before: WorkoutState | null, after: WorkoutState): Promise<void> {
  const since = emptyings();
  const held = hold(before, after, signedIn());
  return inTurn(() => store(held, before, after, since));
}

/** The save itself, in its turn. `owner`: only while this phone is still theirs. */
async function store(
  held: Unsaved,
  before: WorkoutState | null,
  after: WorkoutState,
  since: number,
  owner?: string,
): Promise<void> {
  const from = before && held.failed ? held.from : before;
  const reopened = before?.status === "finished" || (held.failed !== null && held.reopened);
  try {
    await saveWorkout(from, after, reopened, since, owner);
  } catch (error) {
    Object.assign(held, { from, reopened });
    saveEnded(held, error instanceof WorkoutDeleted ? "deleted" : "storage");
    retryLater();
    throw error;
  }
  saveEnded(held, null);
  // The workout is saved; a cache that could not be updated is not a failed save.
  await foldSaved(from, before, after, reopened).catch(() => undefined);
}

/** The pause before a save that failed is tried again. */
const RETRY_MS = 5_000;
let retryTimer: number | null = null;

/** Try again after the pause, and after another one for as long as something is still unsaved. */
function retryLater(): void {
  if (retryTimer !== null || countUnsaved() === 0) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void Promise.all(toRetry().map((held) => inTurn(() => retry(held)).catch(() => undefined)))
      .then(retryLater);
  }, RETRY_MS);
}

function stopRetrying(): void {
  if (retryTimer !== null) window.clearTimeout(retryTimer);
  retryTimer = null;
}

/**
 * One more try to store a change that failed. Everything is looked at now, in its turn: a newer
 * save that waits writes it all itself, and with none waiting `after` is the newest state, so an
 * older one is never written over it.
 */
async function retry(held: Unsaved): Promise<void> {
  const since = emptyings();
  // Another tab may have signed in someone else on this phone.
  const user = await rememberedUser();
  if (!toRetry().includes(held)) return;
  if (held.owner && user && user.id !== held.owner) {
    clearUnsaved(held.after.sessionId);
    return;
  }
  held.waiting += 1;
  await store(held, held.before, held.after, since, held.owner);
}

/** As `foldIntoCache`, also after failed saves: what is folded so far is the workout `from`. */
async function foldSaved(
  from: WorkoutState | null,
  before: WorkoutState | null,
  after: WorkoutState,
  reopened: boolean,
): Promise<void> {
  if (after.status !== "finished") {
    if (reopened) await unfold(after.sessionId, "reopened");
    return;
  }
  // Only a save of the whole failed before: the server having it says that it was folded.
  const folded = from ?? ((await sessionSent(after.sessionId)) ? before : null);
  await foldIntoCache(folded, after);
}

/** Save a whole workout, or not at all: the caller deals with a failure, so it is not tried again. */
async function saveOrDrop(state: WorkoutState): Promise<void> {
  try {
    await saveChange(null, state);
  } catch (error) {
    clearUnsaved(state.sessionId);
    throw error;
  }
}

/** A new workout, started now and saved on this device. */
export async function startWorkout(
  sessionId: string,
  planId: string,
  prepared: PreparedWorkout,
): Promise<WorkoutState> {
  const created = createWorkout({ sessionId, planId, prepared });
  const state = reduce(created, { type: "START" }, Date.now());
  await saveOrDrop(state);
  return state;
}

// ---- Prepared workouts, also without signal

const isNetworkError = (error: unknown) =>
  error instanceof ApiErrorClass && error.code === NETWORK_ERROR;

/**
 * Count a finished workout once in every kept answer that does not count it yet, so the next workout
 * without signal starts from its marks and Today says the same. Runs when it finishes and again
 * when it is fixed; a reopened workout is taken out until it finishes again. Saved as a whole
 * (`before` null: opened, or moved here from an older version) it is counted only if the server
 * has not got it: one it has is in the kept answers, or beside them since it was finished.
 */
export async function foldIntoCache(
  before: WorkoutState | null,
  after: WorkoutState,
): Promise<void> {
  if (after.status !== "finished") {
    if (before?.status === "finished") await unfold(after.sessionId, "reopened");
  } else if (before?.status === "finished") {
    await foldFinished(after, "fixed");
  } else if (before || !(await sessionSent(after.sessionId))) {
    await foldFinished(after, "finished");
  }
}

/**
 * The prepared workout: from the server (and kept for later), else the copy kept offline. Both
 * have the finished workouts on this phone that the answer cannot count folded in, also when the
 * answer is one still fresh in memory from before a workout ended.
 */
export async function preparedWorkout(
  planId: string,
  workoutId: string,
): Promise<PreparedWorkout> {
  try {
    const client = getQueryClient();
    const query = prepareQuery(planId, workoutId);
    const answer = await client.fetchQuery(query);
    // In turn: a workout finished a moment ago is saved (and folded) before it is read.
    return await inTurn(async () =>
      cachePrepared(
        planId,
        workoutId,
        answer,
        askedFor.get(answer) ?? unknownAsk(),
        await finishedWorkouts(),
      ),
    );
  } catch (error) {
    const kept = isNetworkError(error) ? await cachedPrepared(planId, workoutId) : null;
    if (kept) return kept;
    throw error;
  }
}

/**
 * Today prepares its workouts ahead, so they can start at the gym without signal. The figures
 * on Today are then worked out again: their goals come from these copies.
 */
export async function prefetchPrepared(planId: string, workoutIds: string[]): Promise<void> {
  await Promise.all(workoutIds.map((id) => preparedWorkout(planId, id).catch(() => undefined)));
  await refreshShown().catch(() => undefined);
}

// ---- Workouts this device holds

/** Task 15 kept workouts in localStorage; move them into the queue once, then remove them. */
export async function migrateLegacyWorkouts(): Promise<void> {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(LEGACY_WORKOUT_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    type Legacy = { version: number; state: WorkoutState } | null;
    let saved: Legacy = null;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "null") as Legacy;
    } catch {
      // Unreadable: nothing to rescue.
    }
    try {
      if (saved?.version === 1) await saveOrDrop(saved.state);
      localStorage.removeItem(key); // only once IndexedDB has it
    } catch {
      // Not saved: keep the old copy and try again on the next start.
    }
  }
}

/**
 * What this phone has of a workout: the newest state, also while it could not be stored. It may be
 * held under the id from before an `id_conflict`.
 */
async function onPhone(sessionId: string): Promise<WorkoutState | null> {
  const held = () => heldFor(signedIn());
  const asked = held().find(({ after }) => after.sessionId === sessionId);
  if (asked) return asked.after;
  if (held().length > 0) {
    const id = await currentSessionId(sessionId);
    for (const entry of held()) {
      const same = (await currentSessionId(entry.after.sessionId)) === id;
      if (same && isHeld(entry)) return entry.after;
    }
  }
  return loadSession(sessionId);
}

/**
 * Every workout on this phone (`listWorkouts`), those with changes not stored yet as they are held.
 * If the storage cannot even be read, those alone.
 */
async function workoutsHere(): Promise<
  Pick<Awaited<ReturnType<typeof listWorkouts>>[number], "state" | "unsynced" | "reopened">[]
> {
  const held = heldFor(signedIn()); // before the storage is read: stored since, it is in both
  const stored = await listWorkouts().catch((error: unknown) => {
    if (held.length === 0) throw error;
    return [];
  });
  const newest = await Promise.all(
    held.map(async ({ before, after, reopened }) => {
      const id = await currentSessionId(after.sessionId).catch(() => after.sessionId);
      const copy = stored.find(({ state }) => state.sessionId === id);
      return {
        state: { ...after, sessionId: id },
        unsynced: true,
        reopened:
          after.status === "active" &&
          (reopened || before?.status === "finished" || copy?.reopened === true),
      };
    }),
  );
  const ids = new Set(newest.map(({ state }) => state.sessionId));
  return [...stored.filter(({ state }) => !ids.has(state.sessionId)), ...newest];
}

/** The session as the server has it. That it has one also ends "deleted here" (marks.ts). */
async function fetchSession(sessionId: string): Promise<SessionDetail> {
  const deletedThen = await deletedHere();
  const detail = await api<SessionDetail>(`/api/v1/sessions/${sessionId}`);
  await onServerAgain([sessionId], deletedThen);
  return detail;
}

type ServerStatus = "active" | "ended" | "unknown" | "unreachable";

async function serverStatus(sessionId: string): Promise<ServerStatus> {
  try {
    const detail = await fetchSession(sessionId);
    return detail.status === "active" ? "active" : "ended";
  } catch (error) {
    if (error instanceof ApiErrorClass && error.status === 404) return "unknown";
    return "unreachable";
  }
}

/**
 * The unfinished workout Today offers to resume, if any. Tidies up on the way: a finished
 * workout the server has is forgotten here, and so is an unfinished one the server says was
 * finished or deleted, once nothing of it is left to send (asked again as it is forgotten: a set
 * may be logged while the server answers). One that only reads as finished (an older version's
 * "all done") is saved so, to be sent.
 */
export async function findResumable(): Promise<string | null> {
  // Tidying writes, which may fail (storage full): what is here can still be resumed.
  const upgraded = await upgradeToday().then(
    () => true,
    () => false,
  );
  const local = await workoutsHere();
  for (const { state, unsynced } of upgraded ? local : []) {
    if (state.status !== "finished") continue;
    const tidied = unsynced ? saveUpgraded(state.sessionId) : forgetIfSent(state.sessionId);
    await tidied.catch(() => undefined);
  }
  const active = local
    .filter(({ state }) => state.status === "active")
    .sort((a, b) => (b.state.startedAt ?? 0) - (a.state.startedAt ?? 0));
  for (const { state, unsynced, reopened } of active) {
    const status = await serverStatus(state.sessionId);
    if (status === "active" || status === "unreachable") return state.sessionId;
    if (!unsynced) await forgetIfSent(state.sessionId).catch(() => undefined);
    // Never reached the server yet (started offline), or reopened here, which it has not heard
    // yet: still this device's to resume. Finished elsewhere: not, also with a change here still
    // to send (a later one could make the finished workout active again).
    else if (status === "unknown" || reopened) return state.sessionId;
  }
  return null;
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
    removed: false, // the server sends only the sets that were not removed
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
  if (detail.status !== "active") {
    const ended = detail.ended_at ? new Date(detail.ended_at).getTime() : Date.now();
    return carryForward({
      ...restored,
      status: "finished",
      phase: "done",
      cursor: null,
      endedAt: ended,
    });
  }
  // Plan edits made during the session (skips, added sets, moves) are only on the device that
  // made them; a workout resumed on another device starts from the plan again for those.
  // Recompute the cursor the same way every event does. With every set logged it is finished
  // (an older version left such a workout active), at its last set rather than now. The sets
  // still to do start from the sets logged before them, as on the phone that logged them.
  return carryForward(settle(restored, last?.completedAt ?? Date.now()));
}

/** This device's copy, else the server's. Not one the user is deleting: the server may have it. */
export async function loadWorkout(sessionId: string): Promise<WorkoutState> {
  const id = await currentSessionId(sessionId).catch(() => sessionId);
  const leaving = await beingDeleted().catch(() => new Set<string>());
  if (leaving.has(id)) throw new WorkoutDeleted();
  const local = await onPhone(sessionId);
  if (local) return local;
  const since = clearings();
  const detail = await fetchSession(sessionId);
  if (!detail.plan_id) throw new Error("session without a plan cannot be resumed");
  const state = restoreSession(detail, await preparedWorkout(detail.plan_id, detail.workout_id));
  // The server has it as it is: nothing to send, and nothing to count again.
  if (state.status === detail.status) await saveFetched(since, state);
  return state;
}

/** Which workout of the plan a session is: from this device's copy, else from the server. */
export async function sessionWorkout(sessionId: string): Promise<{ id: string; name: string }> {
  const local = await onPhone(sessionId);
  if (local) {
    const { id, name } = local.prepared.session_template.workout;
    return { id, name };
  }
  const detail = await fetchSession(sessionId);
  return { id: detail.workout_id, name: detail.workout_name };
}
