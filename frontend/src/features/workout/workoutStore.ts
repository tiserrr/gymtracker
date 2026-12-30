// Where a workout in progress lives between page loads, and how it is rebuilt.
//
// 1. This device: every change is saved to the offline queue in IndexedDB (offline/queue.ts), so
//    a reload, a closed tab or a day without signal resumes exactly where it was, with skips,
//    moves, added sets and the rest timer. The queue also sends it to the server.
// 2. Another device, or cleared storage: the session is read back from the server
//    (GET /sessions/{id}), its workout prepared again from the plan it was started with
//    (GET /sessions/{id}/prepared), and the logged sets matched onto it.
import { api, ApiErrorClass, getQueryClient, isNoAnswer, ME_KEY, type Me } from "../../api/client";
import { askedFor, exerciseListQuery, prepareQuery } from "../../api/queries";
import type { components } from "../../api/schema";
import { ClearedMeanwhile, clearings } from "../../offline/clearings";
import {
  cachedPrepared,
  cachePrepared,
  countIn,
  rememberedUser,
  type ServerCopy,
} from "../../offline/db";
import { ask } from "../../offline/asks";
import { keptExerciseList } from "../../offline/exerciseList";
import { beingDeleted, deletedHere, onServerAgain, WorkoutDeleted } from "../../offline/marks";
import {
  copyOf,
  currentSessionId,
  forgetIfSent,
  type Here,
  inTurn,
  listWorkouts,
  loadSession,
  saveFetched,
  saveUpgraded,
  saveWorkout,
  sessionSent,
  setsAlone,
} from "../../offline/queue";
import { syncer } from "../../offline/sync";
import {
  finishedWorkouts,
  foldFinished,
  hearOf,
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
  keepUnsavedOf,
  onUnsavedChange,
  saveEnded,
  toRetry,
  type Unsaved,
} from "../../offline/unsaved";
import { type Known, stateOf } from "../../offline/workoutState";
import type { Workout } from "../plan/ops";
import { readableSlug } from "../today/workoutList";
import { fromPrepared, type ListedExercise } from "./exerciseList";
import { plannedSlugs } from "./rewards";
import {
  addedSetKey,
  type Adjustments,
  blockSteps,
  broughtWarmups,
  carryForward,
  createWorkout,
  isBrought,
  isWarmup,
  liveSets,
  type LoggedSet,
  type Member,
  oneMore,
  type PlannedSet,
  type PreparedWorkout,
  reduce,
  settle,
  type Side,
  stepKey,
  timeLeftS,
  withAdjustments,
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

/** Who is signed in on this phone (owner.ts); if its storage cannot be read, in this tab. */
export const signedIn = async (): Promise<string | undefined> => {
  const inTab = () => getQueryClient().getQueryData<Me | null>(ME_KEY);
  return (await rememberedUser().catch(inTab))?.id;
};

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
  const held = hold(before, after);
  return inTurn(() => store(held, before, after));
}

/** The save itself, in its turn. */
async function store(
  held: Unsaved,
  before: WorkoutState | null,
  after: WorkoutState,
): Promise<void> {
  const from = before && held.failed ? held.from : before;
  const reopened = before?.status === "finished" || (held.failed !== null && held.reopened);
  try {
    if (!isHeld(held)) throw new ClearedMeanwhile(); // signed out since it was asked for
    await saveWorkout(from, after, reopened);
  } catch (error) {
    Object.assign(held, { from, reopened });
    // This tells the listener above, which tries again after a pause.
    saveEnded(held, error instanceof WorkoutDeleted ? "deleted" : "storage");
    // This phone is not theirs any more: ask who is signed in, so that their workout leaves the
    // screen. A question already on its way is not asked again.
    if (error instanceof ClearedMeanwhile) {
      void getQueryClient().invalidateQueries({ queryKey: ME_KEY }, { cancelRefetch: false });
    }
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
  // Another tab may have signed in someone else on this phone. With nobody, it is still held: they
  // may sign in again.
  const user = await rememberedUser();
  if (user) keepUnsavedOf(user.id);
  if (!toRetry().includes(held)) return;
  held.waiting += 1;
  await store(held, held.before, held.after);
}

/**
 * Count a finished workout once in every kept answer that does not count it yet, so the next workout
 * without signal starts from its marks and Today says the same. Runs when it finishes and again
 * when it is fixed; a `reopened` one is taken out until it finishes again. `from` is the workout as
 * it was last stored, so as it was counted. Saved as a whole (`from` null: opened, or no save of
 * it worked yet) it is counted only if the server has not got it: one it has is in the kept
 * answers, or beside them since it was finished.
 */
export async function foldSaved(
  from: WorkoutState | null,
  before: WorkoutState | null,
  after: WorkoutState,
  reopened: boolean,
): Promise<void> {
  if (after.status !== "finished") {
    if (reopened) await unfold(after.sessionId);
    return;
  }
  const unsent = from === null && !(await sessionSent(after.sessionId));
  // `from` null after failed saves: if the server has it, the kept answers have it as `before`.
  const counted = from ?? (unsent ? null : before);
  if (counted?.status === "finished") await foldFinished(after, "fixed");
  else if (counted || unsent) await foldFinished(after, "finished");
}

/** Adjusted before it starts. Its predicted time is that of what is left, also for the server. */
function adjusted(state: WorkoutState, adjustments?: Adjustments): WorkoutState {
  if (!adjustments) return state;
  const next = settle(withAdjustments(state, adjustments), 0);
  const prediction = { ...next.prepared.prediction, total_s: timeLeftS(next) };
  return { ...next, prepared: { ...next.prepared, prediction } };
}

/** A new workout, started now and saved on this device. It is of who this tab shows, as `prepared`
 * is: the save refuses it if someone else is signed in by now. */
export async function startWorkout(
  sessionId: string,
  planId: string,
  prepared: PreparedWorkout,
  adjustments?: Adjustments,
): Promise<WorkoutState> {
  const shown = getQueryClient().getQueryData<Me | null>(ME_KEY);
  const owner = shown === undefined ? await signedIn() : shown?.id;
  const created = createWorkout({ sessionId, planId, prepared, owner });
  const state = reduce(adjusted(created, adjustments), { type: "START" }, Date.now());
  try {
    await saveChange(null, state);
  } catch (error) {
    clearUnsaved(sessionId); // the caller deals with it: it is not tried again
    throw error;
  }
  return state;
}

// ---- Prepared workouts, also without signal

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
        askedFor.get(answer)!,
        await finishedWorkouts(),
      ),
    );
  } catch (error) {
    const kept = isNoAnswer(error) ? await cachedPrepared(planId, workoutId) : null;
    if (kept) return kept;
    throw error;
  }
}

/**
 * The workout of a session the server has, to go on with it here. From the plan as it was when the
 * session was started, never the copy kept for the next workout: the plan may have changed since.
 */
async function preparedAgain(sessionId: string): Promise<PreparedWorkout> {
  const then = await finishedWorkouts();
  const asked = await ask();
  const answer = await api<PreparedWorkout>(`/api/v1/sessions/${sessionId}/prepared`);
  return inTurn(async () => countIn(answer, asked, then, await finishedWorkouts()));
}

/**
 * Today prepares its workouts ahead, so they can start at the gym without signal. The figures
 * on Today are then worked out again: their goals come from these copies.
 */
export async function prefetchPrepared(planId: string, workoutIds: string[]): Promise<void> {
  await Promise.all(workoutIds.map((id) => preparedWorkout(planId, id).catch(() => undefined)));
  await refreshShown().catch(() => undefined);
  // The list of all exercises, for Swap and Add. Last: it is big, and nothing needs it to start.
  await getQueryClient().prefetchQuery(exerciseListQuery);
}

// ---- Workouts this device holds

/**
 * What this phone has of a workout: the newest state, also while it could not be stored. It may be
 * held under the id from before an `id_conflict`.
 */
export async function onPhone(sessionId: string): Promise<WorkoutState | null> {
  const user = await signedIn();
  const held = () => heldFor(user);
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
async function workoutsHere(): Promise<Here[]> {
  const held = heldFor(await signedIn()); // before the storage is read: stored since, it is in both
  const stored = await listWorkouts().catch((error: unknown) => {
    if (held.length === 0) throw error;
    return [];
  });
  const newest = await Promise.all(
    held.map(async ({ before, after, reopened }) => {
      const id = await currentSessionId(after.sessionId).catch(() => after.sessionId);
      const copy = stored.find(({ state }) => state.sessionId === id);
      const known: Known = {
        here: after.status,
        unsent: true,
        reopened: reopened || before?.status === "finished" || copy?.known.reopened === true,
        server: copy?.known.server ?? null,
      };
      return { state: { ...after, sessionId: id }, known, is: stateOf(known) };
    }),
  );
  const ids = new Set(newest.map(({ state }) => state.sessionId));
  return [...stored.filter(({ state }) => !ids.has(state.sessionId)), ...newest];
}

/** The session as the server has it. That it has one also ends "deleted here" (marks.ts). */
export async function fetchSession(sessionId: string): Promise<SessionDetail> {
  const deletedThen = await deletedHere();
  const detail = await api<SessionDetail>(`/api/v1/sessions/${sessionId}`);
  await onServerAgain([sessionId], deletedThen);
  return detail;
}

/** The server's copy of a workout; null: it could not be asked. */
async function onServer(sessionId: string): Promise<ServerCopy | null> {
  try {
    return copyOf(await fetchSession(sessionId));
  } catch (error) {
    const none = error instanceof ApiErrorClass && error.status === 404;
    return none ? { status: "none", endedAt: null } : null;
  }
}

/**
 * The unfinished workout Today offers to resume, if any: the server is asked whether another
 * device finished or deleted it. Tidies up on the way: one that is over is forgotten here once
 * nothing of it is left to send (asked again as it is forgotten: a set may be logged while the
 * server answers). One that only reads as finished (an older version's "all done") is saved so,
 * to be sent.
 */
export async function findResumable(): Promise<string | null> {
  // Tidying writes, which may fail (storage full): what is here can still be resumed.
  const upgraded = await upgradeToday().then(
    () => true,
    () => false,
  );
  const local = await workoutsHere();
  for (const { state, known, is } of upgraded ? local : []) {
    if (is !== "finished") continue;
    const tidied = known.unsent ? saveUpgraded(state.sessionId) : forgetIfSent(state.sessionId);
    await tidied.catch(() => undefined);
  }
  const open = local
    .filter(({ is }) => is !== "finished")
    .sort((a, b) => (b.state.startedAt ?? 0) - (a.state.startedAt ?? 0));
  for (const { state, known } of open) {
    const id = state.sessionId;
    const server = await onServer(id);
    if (server) await inTurn(() => hearOf(id, server)).catch(() => undefined);
    const is = stateOf({ ...known, server: server?.status ?? known.server });
    if (is === "active" || is === "reopened") return id;
    // A change that could not be stored yet keeps it here too.
    if (!known.unsent) await forgetIfSent(id).catch(() => undefined);
  }
  return null;
}

/** A set as the server has it. Which step of the workout it was is not known here. */
export function toLogged(set: SetOut): LoggedSet {
  const ms = (value: string) => new Date(value).getTime();
  return {
    id: set.id,
    stepKey: null,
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

/** The newer version of each set. */
export function newest(sets: LoggedSet[], others: LoggedSet[]): LoggedSet[] {
  const byId = new Map(sets.map((set) => [set.id, set]));
  for (const set of others) {
    const there = byId.get(set.id);
    if (!there || set.updatedAt > there.updatedAt) byId.set(set.id, set);
  }
  return [...byId.values()];
}

/** The sets the server has, with those that wait on this phone where they are newer. */
export const mergePending = (detail: SessionDetail, pending: LoggedSet[]): LoggedSet[] =>
  newest(detail.sets.map(toLogged), pending);

const isWorking = (set: PlannedSet) => set.kind === "working";

/** The measure of an exercise not known here, from what its sets aim at. */
const measureOf = (set: PlannedSet | undefined) =>
  !set || set.target.kind === "reps" ? "weight_reps" : set.target.kind;

/** A member whose exercise is not the plan's, as the snapshot has it. `plan`: its member there. */
function brought(
  done: Member,
  plan: Member | undefined,
  logged: LoggedSet[],
  list: ListedExercise[],
): Member {
  const exercise = list.find((e) => e.slug === done.slug);
  // What the last set aims at is how it is done now: earlier ones may be from before a swap.
  const last = done.sets.findLast(isWorking);
  const measure = exercise?.measure ?? measureOf(last);
  // Older versions sent the planned lift's weights on with a swap: they were never this one's.
  const planned = new Map(plan?.sets.map((set) => [set.key, set.planWeightKg]));
  const lastPlanned = plan?.sets.findLast(isWorking)?.planWeightKg;
  const inPlan = (set: PlannedSet) => (set.added ? lastPlanned : planned.get(set.key));
  const working = done.sets.filter(isWorking);
  const theirs = plan !== undefined && working.every((set) => set.planWeightKg === inPlan(set));
  const sets = theirs ? working.map((set) => ({ ...set, planWeightKg: null })) : working;
  return {
    ...done,
    plannedSlug: plan?.plannedSlug ?? done.slug,
    name: exercise?.name ?? readableSlug(done.slug),
    measure,
    eachSide: (last?.planSide ?? null) !== null,
    typedKg: sets.at(-1)?.planWeightKg ?? null,
    before: plan ? beforeSwap(plan, sets, logged) : null,
    sets: [...(plan?.sets ?? []).filter(isWarmup), ...sets],
  };
}

/** The plan's sets to swap back to: without those taken away since, with those added. */
function beforeSwap(plan: Member, now: PlannedSet[], logged: LoggedSet[]): PlannedSet[] {
  const own = logged.filter((s) => s.itemId === plan.itemId && s.slug === plan.slug && !s.removed);
  // Those done before the swap keep their side: they do not say how the new one is done.
  const since = now.filter((set) => !own.some((s) => s.setIndex === set.index));
  const keys = new Set(now.map((set) => set.key));
  const sides = new Set(plan.sets.filter(isWorking).map((set) => set.planSide));
  // Of separate right and left sets some go with their side: these were not taken away.
  const all = sides.has("right") && sides.has("left") && since.every((set) => set.planSide === null);
  const kept = plan.sets.filter((set) => isWarmup(set) || all || keys.has(set.key));
  return now.filter((set) => set.added).reduce((sets, set) => oneMore(sets, set)!, kept);
}

/** Warm-ups of the plan's lift are not for the one in its place, but those logged stay. */
function withItsWarmups(m: Member, logged: LoggedSet[]): Member {
  if (!isBrought(m)) return m;
  const done = new Set(
    logged.filter((s) => s.itemId === m.itemId && s.kind === "warmup" && !s.removed).map((s) => s.setIndex),
  );
  const sets = m.sets.flatMap((set) => {
    if (!isWarmup(set) || done.has(set.index)) return [set];
    return broughtWarmups([set], m.measure);
  });
  return { ...m, sets };
}

/**
 * A set logged with another exercise than the member's now, or with other sides than it is done with
 * now, is done with the sides it has: nothing more of it is asked for. (In a superset the snapshot
 * has one side for all rounds.)
 */
function withLoggedSides(m: Member, logged: LoggedSet[]): Member {
  const live = logged
    .filter((s) => s.itemId === m.itemId && s.kind === "working" && !s.removed)
    .sort((a, b) => a.completedAt - b.completedAt);
  const sets = m.sets.map((set) => {
    const done = isWorking(set) ? live.filter((s) => s.setIndex === set.index) : [];
    const fits = (side: Side | null) =>
      side === null ? set.sides.length === 0 : set.sides.includes(side);
    if (done.every((s) => s.slug === m.slug && fits(s.side))) return set;
    const both = done.flatMap((s) => s.side ?? []);
    return { ...set, sides: both, planSide: both.length > 1 ? ("each" as const) : (both[0] ?? null) };
  });
  return { ...m, sets };
}

/**
 * The workout as it was being done on the device that sent the session: its snapshot has the swaps
 * and the added exercises with their sides, and the sets added and removed. What is not in the plan
 * is marked as a change to it. `list`: what is known of the exercises that are not in the plan.
 */
function asPerformed(
  planned: WorkoutState,
  snapshot: Workout,
  logged: LoggedSet[],
  list: ListedExercise[],
): WorkoutState {
  const { prepared } = planned;
  const session_template = { ...prepared.session_template, workout: snapshot };
  const performed = createWorkout({ ...planned, prepared: { ...prepared, session_template } });
  const inPlan = new Map(planned.blocks.flatMap((b) => b.members).map((m) => [m.itemId, m]));
  const restored = (done: Member): Member => {
    const plan = inPlan.get(done.itemId);
    const keys = new Set(plan?.sets.map((set) => set.key));
    const own = (set: PlannedSet) => set.prescriptionId ?? set.key;
    const added = !plan && done.sets[0] !== undefined && own(done.sets[0]) === addedSetKey(done.itemId, 0);
    if (!plan && !added) return done; // of an older version, which sent the plan of another day
    const sets = done.sets.map((set) =>
      keys.has(set.key) ? set : { ...set, key: own(set), prescriptionId: null, added: true },
    );
    const now = { ...done, sets };
    const m = !plan || done.slug !== plan.slug ? brought(now, plan, logged, list) : { ...plan, sets };
    return withLoggedSides(withItsWarmups(m, logged), logged);
  };
  const blocks = performed.blocks.map((b) => ({ ...b, members: b.members.map(restored) }));
  const members = blocks.flatMap((block) => block.members);
  // Also what was logged with an exercise that is not in its place any more.
  const slugs = new Set([
    ...members.filter(isBrought).map((m) => m.slug),
    ...logged.filter((s) => inPlan.get(s.itemId)?.slug !== s.slug).map((s) => s.slug),
  ]);
  return {
    ...planned,
    blocks,
    exercises: Object.fromEntries(list.filter((e) => slugs.has(e.slug)).map((e) => [e.slug, e])),
    plannedChanges: members.flatMap(({ itemId, plannedSlug, slug }) =>
      slug === plannedSlug ? [] : [{ type: "swap" as const, itemId, from: plannedSlug, to: slug }],
    ),
  };
}

/** Whether the workout as sent has, or had, exercises that are not the plan's in its places. */
function hasOthers(snapshot: Workout, prepared: PreparedWorkout, logged: LoggedSet[]): boolean {
  const planned = plannedSlugs(prepared);
  const performed = { session_template: { ...prepared.session_template, workout: snapshot } };
  const now = plannedSlugs({ ...prepared, ...performed });
  const done = logged.map((s) => [s.itemId, s.slug] as const);
  return [...now, ...done].some(([id, slug]) => planned.get(id) !== slug);
}

/** The exercises this workout has beside the plan's; none known: they go by their slug's words. */
async function exercisesFor(
  snapshot: Workout,
  prepared: PreparedWorkout,
  logged: LoggedSet[],
): Promise<ListedExercise[]> {
  if (!hasOthers(snapshot, prepared, logged)) return [];
  const list = getQueryClient().fetchQuery(exerciseListQuery);
  return list.catch(async () => (await keptExerciseList().catch(() => null)) ?? fromPrepared([prepared]));
}

/** These sets with the step of the workout each belongs to: same item, kind, position and side. */
export function onSteps({ blocks }: Pick<WorkoutState, "blocks">, logged: LoggedSet[]): LoggedSet[] {
  const steps = new Map<string, string>();
  blocks.forEach((block, itemIndex) => {
    for (const cursor of blockSteps(block, itemIndex)) {
      const exercise = block.members[cursor.memberIndex]!;
      const set = exercise.sets[cursor.setIndex]!;
      const place = `${exercise.itemId}/${set.kind}/${set.index}/${cursor.side ?? ""}`;
      steps.set(place, stepKey(set, cursor.side));
    }
  });
  return logged.map((set) => {
    const place = `${set.itemId}/${set.kind}/${set.setIndex}/${set.side ?? ""}`;
    return { ...set, stepKey: steps.get(place) ?? null };
  });
}

/** A freshly prepared workout as the session has it, its logged sets put back onto its steps.
 * `logged`: the sets, where this phone has newer ones than the server (`mergePending`). `list`: what
 * is known of the exercises that are not in the plan. */
export function restoreSession(
  detail: SessionDetail,
  prepared: PreparedWorkout,
  owner?: string,
  logged: LoggedSet[] = detail.sets.map(toLogged),
  list: ListedExercise[] = fromPrepared([prepared]),
): WorkoutState {
  const base = asPerformed(
    createWorkout({ sessionId: detail.id, planId: detail.plan_id, prepared, owner }),
    detail.snapshot as unknown as Workout, // checked by the server when it was synced
    logged,
    list,
  );
  const { prediction } = base.prepared;
  const sets = Object.fromEntries(onSteps(base, logged).map((set) => [set.id, set]));

  const last = liveSets({ sets }).at(-1);
  const startedAt = new Date(detail.started_at).getTime();
  const restored: WorkoutState = {
    ...base,
    // As it was started: Adjust today may have made it shorter.
    prepared: {
      ...base.prepared,
      prediction: { ...prediction, total_s: detail.predicted_s ?? prediction.total_s },
    },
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
  // Exercises skipped or moved during the session are so only on the device where that was done; a
  // workout resumed on another device starts from the plan again for those.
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
  const { state, status } = await fromServer(id);
  // The server has it as it is: nothing to send, and nothing to count again.
  if (state.status === status) await saveFetched(since, state);
  return state;
}

/** The workout as the server has it, with the sets that still wait on this phone. Not kept here. */
export async function fromServer(
  sessionId: string,
): Promise<{ state: WorkoutState; status: string }> {
  const owner = await signedIn();
  const detail = await fetchSession(sessionId);
  const prepared = await preparedAgain(sessionId);
  const sets = mergePending(detail, await setsAlone(sessionId));
  const list = await exercisesFor(detail.snapshot as unknown as Workout, prepared, sets);
  return { state: restoreSession(detail, prepared, owner, sets, list), status: detail.status };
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
