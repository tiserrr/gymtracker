// Query and mutation definitions shared by screens. Server state lives in TanStack Query;
// `Me` (who is signed in, their settings and CSRF token) is cached under ME_KEY.
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";

import { clearOfflineData, rememberedUser, rememberUser } from "../offline/db";
import { dropAllHealthData, inTurn, startDelete, type Unsynced, unsynced } from "../offline/queue";
import { type Ask, ask, outdateAsks } from "../offline/asks";
import { sendDelete, syncer } from "../offline/sync";
import { type ExerciseList, keepExerciseList, keptExerciseList } from "../offline/exerciseList";
import { holdBack } from "../offline/unsaved";
import {
  BOARD_KEY,
  type Chosen,
  EXERCISES_KEY,
  keepBoard,
  keepToday,
  keptBoard,
  keptToday,
  outdateExerciseList,
  refreshShown,
  userDate,
} from "../offline/today";
import { forgetPlanQueues } from "./planQueues";
import { outdateAgents } from "./agents";
import { outdateProgress, PROGRESS_KEY } from "./progress";
import { exerciseTogether } from "./exercisesTogether";
import { cameFromPhone, noteSource } from "./savedHere";
import {
  api,
  apiFile,
  ApiErrorClass,
  fetchMe,
  getQueryClient,
  isNetworkError,
  isNoAnswer,
  ME_KEY,
  type Me,
  showTo,
  signedInAs,
} from "./client";
import type { ListedExercise } from "../features/workout/exerciseList";
import type { components } from "./schema";

export type Settings = components["schemas"]["SettingsOut"];
export type SettingsIn = components["schemas"]["SettingsIn"];
export type Providers = components["schemas"]["Providers"];
export type Today = components["schemas"]["Today"];
export type Board = components["schemas"]["Board"];
export type PlanOut = components["schemas"]["PlanOut"];
export type PreparedWorkout = components["schemas"]["PreparedWorkout"];

/**
 * The signed-in user, or null when signed out. Without signal: the user remembered on this
 * device (without a CSRF token), so the app still opens at the gym.
 */
export const meQuery = queryOptions({
  queryKey: ME_KEY,
  queryFn: async (): Promise<Me | null> => {
    try {
      return await fetchMe();
    } catch (error) {
      if (error instanceof ApiErrorClass && error.status === 401) return null;
      const remembered = isNoAnswer(error) ? await rememberedUser() : undefined;
      if (remembered) {
        showTo(remembered);
        return remembered;
      }
      throw error;
    }
  },
  staleTime: 5 * 60_000,
});

export const providersQuery = queryOptions({
  queryKey: ["auth", "providers"],
  queryFn: () => api<Providers>("/api/v1/auth/providers"),
  staleTime: Infinity,
});

/** `connectingAgent`: an agent waits in this browser. The link remembers only that, yes or no. */
export function startEmailSignIn(email: string, connectingAgent: boolean): Promise<void> {
  const json: components["schemas"]["StartRequest"] = { email, connecting_agent: connectingAgent };
  return api<void>("/api/v1/auth/email/start", { method: "POST", json });
}

/** Spend an emailed link; on success the session cookie is set and `Me` is cached. */
export async function verifyEmailToken(
  token: string,
): Promise<{ me: Me; connectingAgent: boolean }> {
  const { connecting_agent: connectingAgent, ...me } = await api<components["schemas"]["SignedIn"]>(
    "/api/v1/auth/email/verify",
    { method: "POST", json: { token } },
  );
  return { me: await signedInAs(me), connectingAgent };
}

export async function startDemo(): Promise<Me> {
  return signedInAs(await api<Me>("/api/v1/demo", { method: "POST" }));
}

/** This device forgets the user: cached answers, and every workout and set kept offline. */
async function forgetEverything(): Promise<void> {
  syncer.reset();
  await clearOfflineData();
  const client = getQueryClient();
  client.clear();
  forgetPlanQueues(client);
  client.setQueryData(ME_KEY, null);
}

/** Signing out would lose logged sets, workouts, or deletes that have not reached the server. */
export class UnsyncedWork extends Error implements Unsynced {
  readonly sets: number;
  readonly workouts: number;
  readonly deletes: number;

  constructor({ sets, workouts, deletes }: Unsynced) {
    super("unsynced_work");
    this.name = "UnsyncedWork";
    this.sets = sets;
    this.workouts = workouts;
    this.deletes = deletes;
  }
}

/**
 * Sign out (also how a visitor leaves the demo). Signing out clears this device, so the next
 * person on it sees nothing. Sets logged offline are sent first; if some still have not reached
 * the server, this throws `UnsyncedWork` unless the user chose `discardUnsynced`.
 */
export async function signOut({ discardUnsynced = false } = {}): Promise<void> {
  if (!discardUnsynced) {
    await syncer.syncNow();
    const left = await unsynced();
    if (left.sets + left.workouts + left.deletes > 0) throw new UnsyncedWork(left);
  }
  try {
    await api<void>("/api/v1/auth/logout", { method: "POST", allowUnauthenticated: true });
  } catch (error) {
    // Offline: this device is signed out all the same once it is cleared, and the server session
    // it could not end expires on its own (30 days without use). A server error is reported.
    if (!isNetworkError(error)) throw error;
  } finally {
    await forgetEverything();
  }
}

/**
 * Withdraw health consent: the server deletes pain scores, and so does this device, everywhere
 * it keeps one (logged sets, last time inside prepared workouts, the prepare cache, and the
 * progress cache, whose points and set history carry pain).
 */
export async function withdrawHealthConsent(): Promise<void> {
  await api<void>("/api/v1/me/consent/health", { method: "DELETE" });
  await dropAllHealthData();
  getQueryClient().setQueryData<Me | null>(ME_KEY, (me) => me && { ...me, health_consent: false });
  getQueryClient().removeQueries({ queryKey: ["prepare"] });
  getQueryClient().removeQueries({ queryKey: ["progress"] });
  await getQueryClient().fetchQuery({ ...meQuery, staleTime: 0 });
}

/** Delete the account and everything in it, on the server and on this device. */
export async function deleteAccount(confirmEmail: string): Promise<void> {
  await api<void>("/api/v1/me", { method: "DELETE", json: { confirm_email: confirmEmail } });
  await forgetEverything();
}

export interface OnboardingChoices {
  units: "kg" | "lb";
  timezone: string;
  healthConsent: boolean;
}

/** Save the onboarding choices. Terms go last, so a half-saved onboarding is asked again. */
export async function completeOnboarding(current: Settings, choices: OnboardingChoices) {
  const settings: SettingsIn = {
    units: choices.units,
    timezone: choices.timezone,
    locale: "en",
    increments: current.increments as SettingsIn["increments"],
    default_seconds_per_rep: current.default_seconds_per_rep,
    default_setup_s: current.default_setup_s,
  };
  await api<Settings>("/api/v1/me/settings", { method: "PUT", json: settings });
  if (choices.healthConsent) {
    await api<void>("/api/v1/me/consent/health", { method: "POST" });
  }
  await api<void>("/api/v1/me/terms", { method: "POST" });
  // Fresh `Me` (needs_terms is now false) before the route guard looks again.
  return getQueryClient().fetchQuery({ ...meQuery, staleTime: 0 });
}

// ---- Training

/**
 * Today's workouts, with those finished on this phone that the answer cannot know of. Without
 * signal: the answer kept last. On a later day it offers nothing as today's; the plan's workouts
 * kept on the phone are there to choose from (`features/today/offlineToday.ts`).
 */
export const todayQuery = queryOptions({
  queryKey: ["today"],
  queryFn: async (): Promise<Today> => {
    const date = userDate();
    try {
      const asked = await ask();
      const today = await keepToday(asked, date, await api<Today>("/api/v1/today"));
      noteSource(["today"], false);
      return today;
    } catch (error) {
      const kept = isNoAnswer(error) ? await keptToday(date) : null;
      if (kept) {
        noteSource(["today"], true);
        return kept;
      }
      throw error;
    }
  },
});

/**
 * Today's figures: the plate, nearly yours, the last workouts and the plates won. `chosen` is the
 * workout Today shows, also one ahead of its day; null when it shows none. Without signal: the
 * figures kept last, whatever workout they were asked for, with everything finished on this
 * phone counted in and the goal worked out for `chosen`.
 */
export const boardQuery = (chosen: Chosen | null) =>
  queryOptions({
    queryKey: [...BOARD_KEY, chosen],
    queryFn: async ({ queryKey }): Promise<Board> => {
      const params = new URLSearchParams(
        chosen ? { plan_id: chosen.planId, workout_id: chosen.workoutId } : {},
      );
      try {
        const asked = await ask();
        const board = await api<Board>(`/api/v1/progress/board${chosen ? `?${params}` : ""}`);
        const shown = await keepBoard(asked, chosen, board);
        noteSource(queryKey, false);
        return shown;
      } catch (error) {
        const kept = isNoAnswer(error) ? await keptBoard(chosen) : null;
        if (kept) {
          noteSource(queryKey, true);
          return kept;
        }
        throw error;
      }
    },
  });

export const planQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plans", planId],
    queryFn: () => api<PlanOut>(`/api/v1/plans/${planId}`),
  });

/** What was known when each prepared workout in memory was asked for (`preparedWorkout`). */
export const askedFor = new WeakMap<PreparedWorkout, Ask>();

/** Everything the phone needs for one workout. A POST, but it changes nothing on the server. */
export const prepareQuery = (planId: string, workoutId: string) =>
  queryOptions({
    queryKey: ["prepare", planId, workoutId],
    queryFn: async () => {
      const asked = await ask();
      const answer = await api<PreparedWorkout>("/api/v1/workouts/prepare", {
        method: "POST",
        json: { plan_id: planId, workout_id: workoutId },
      });
      askedFor.set(answer, asked);
      return answer;
    },
    structuralSharing: false, // `askedFor` goes by the answer itself, not a merged copy
    staleTime: 60_000,
  });

/**
 * Every exercise in short form, to swap to or add any of them, with the workouts finished on this
 * phone counted in. Without signal: the list kept last, which does not count as new. It is a big
 * answer, so a new one is asked for less often than the workouts are; what changes it here (a sync,
 * the settings, the plan) makes it old at once.
 */
export const exerciseListQuery = queryOptions({
  queryKey: EXERCISES_KEY,
  queryFn: async ({ queryKey }): Promise<ListedExercise[]> => {
    try {
      const asked = await ask();
      const list = await keepExerciseList(
        asked,
        await api<ExerciseList>("/api/v1/workouts/exercises"),
      );
      noteSource(queryKey, false);
      return list;
    } catch (error) {
      const kept = isNoAnswer(error) ? await keptExerciseList() : null;
      if (kept) {
        noteSource(queryKey, true);
        return kept;
      }
      throw error;
    }
  },
  staleTime: ({ queryKey }) => (cameFromPhone(queryKey) ? 0 : 5 * 60_000),
});

/**
 * `plan` as the server has it now. What is in memory was prepared from another revision of it if
 * the plan was changed in another tab or on another device: that counts as old from here on,
 * however new it is, and is asked for again where it is on the screen.
 */
export function prepareAgain(plan: PlanOut): void {
  const client = getQueryClient();
  const filter = {
    queryKey: ["prepare", plan.id],
    predicate: ({ state }: { state: { data: unknown } }) => {
      const answer = state.data as PreparedWorkout | undefined;
      return !!answer && answer.session_template.plan_revision_id !== plan.revision_id;
    },
  };
  // The plan says which lifts are held, in the list of all exercises too.
  if (client.getQueryCache().findAll(filter).length > 0) void outdateExerciseList();
  void client.invalidateQueries(filter);
}

/** Where setting up the sample plan stands, for one signed-in user. */
interface Sample {
  user: string | undefined;
  /** A plan made of it and not yet activated, so that trying again does not make a second one. */
  planId?: string;
  running?: Promise<PlanOut>;
}

const samples = new WeakMap<QueryClient, Sample>();

/**
 * Make the sample plan (the invented reference plan shipped with the app) the active plan. Asked
 * again while it runs, or after an activation that got no answer, there is still one plan.
 */
export function tryReferencePlan(): Promise<PlanOut> {
  const client = getQueryClient();
  const user = client.getQueryData<Me | null>(ME_KEY)?.id;
  let sample = samples.get(client);
  if (!sample || sample.user !== user) samples.set(client, (sample = { user }));
  const its = sample;
  its.running ??= setUpSample(its).finally(() => {
    its.running = undefined;
    // Not waited for: without signal it would pause, and the button would spin.
    void client.invalidateQueries({ queryKey: plansQuery.queryKey, exact: true });
  });
  return its.running;
}

async function setUpSample(sample: Sample): Promise<PlanOut> {
  if (sample.planId) {
    try {
      return await activateSample(sample, sample.planId);
    } catch (error) {
      if (isNetworkError(error)) throw error;
      // The server refuses it (deleted since, say): make it anew.
      delete sample.planId;
    }
  }
  // Loaded only when asked for, so the plan is not in the main bundle.
  const { default: document } = await import("../features/today/reference-plan.json");
  // Marked as ours: an agent must not take it for a plan this person chose.
  const body = { document, sample: true };
  const plan = await api<PlanOut>("/api/v1/plans/import", { method: "POST", json: body });
  sample.planId = plan.id;
  return activateSample(sample, plan.id);
}

async function activateSample(sample: Sample, planId: string): Promise<PlanOut> {
  const plan = await api<PlanOut>(`/api/v1/plans/${planId}/activate`, { method: "POST" });
  delete sample.planId; // done: asked for later, it is a new one
  await getQueryClient().invalidateQueries({ queryKey: todayQuery.queryKey });
  await outdateExerciseList();
  await (await outdateProgress(getQueryClient())).asked; // the followed plan says which are held
  return plan;
}

// ---- Plans and the exercise library (plan editor)

export type ExerciseSummary = components["schemas"]["ExerciseSummary"];
export type ExerciseDetail = components["schemas"]["ExerciseDetail"];
export type RevisionSummary = components["schemas"]["RevisionSummary"];
export type AgentChange = components["schemas"]["AgentChange"];
export type UndoneOut = components["schemas"]["UndoneOut"];
export type PlanDocumentIn = components["schemas"]["PlanDocument-Input"];

export const plansQuery = queryOptions({
  queryKey: ["plans"],
  queryFn: () => api<PlanOut[]>("/api/v1/plans"),
});

export const revisionsQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plans", planId, "revisions"],
    queryFn: () => api<RevisionSummary[]>(`/api/v1/plans/${planId}/revisions`),
  });

/** What agents changed in the plan and the person has not looked at yet, the newest first. */
export const unseenQuery = (planId: string) =>
  queryOptions({
    queryKey: ["plans", planId, "unseen"],
    queryFn: () => api<AgentChange[]>(`/api/v1/plans/${planId}/unseen-agent-changes`),
    // One that failed takes the line away; the next look comes by itself (`useAgentChanges`).
    retry: false,
  });

/**
 * The person has seen these changes. Only these: one that arrived while they were looking is not
 * among them, and stays to be looked at.
 */
export async function keepChanges(planId: string, revisionIds: string[]): Promise<void> {
  await api<void>(`/api/v1/plans/${planId}/revisions/seen`, {
    method: "POST",
    signal: planTimeLimit(),
    json: { revision_ids: revisionIds } satisfies components["schemas"]["SeenIn"],
  });
  changesAnswered(planId, revisionIds);
}

/** The server has them as seen: they leave every screen at once, before it is asked again. */
export function changesAnswered(planId: string, revisionIds: string[]): void {
  const client = getQueryClient();
  const left = (ids: string[] | undefined) => (ids ?? []).filter((id) => !revisionIds.includes(id));
  const without = <T extends { unseen_agent_changes: string[] }>(had: T): T => ({
    ...had,
    unseen_agent_changes: left(had.unseen_agent_changes),
  });
  // An answer still on its way may be from before.
  void client.cancelQueries({ queryKey: unseenQuery(planId).queryKey });
  client.setQueryData(unseenQuery(planId).queryKey, (had) =>
    had?.filter((change) => !revisionIds.includes(change.revision_id)),
  );
  client.setQueryData(planQuery(planId).queryKey, (had) => had && without(had));
  client.setQueryData(plansQuery.queryKey, (had) =>
    had?.map((plan) => (plan.id === planId ? without(plan) : plan)),
  );
  client.setQueryData(todayQuery.queryKey, (had) =>
    had?.plan_id === planId ? without(had) : had,
  );
  // Asked again as well: an answer still on its way may be from before, and past the fifty that are
  // listed at once there may be more.
  for (const { queryKey } of [unseenQuery(planId), planQuery(planId), plansQuery, todayQuery])
    void client.invalidateQueries({ queryKey, exact: true });
  void outdateAgents(); // their list says which can still be looked at
}

/** One exercise (its name, muscles, substitutes). Library text rarely changes. */
export const exerciseQuery = (slug: string) =>
  queryOptions({
    queryKey: ["exercise", slug],
    queryFn: () => api<ExerciseDetail>(`/api/v1/exercises/${encodeURIComponent(slug)}`),
    staleTime: Infinity,
  });

/**
 * An exercise as a list shows it (name, photo, equipment), null if it is not there. A plan asks for
 * all of its exercises with these, in one request.
 */
export const exerciseInListQuery = (slug: string) =>
  queryOptions({
    queryKey: ["exercise-in-list", slug],
    queryFn: () => exerciseTogether(slug),
    staleTime: Infinity,
  });

export const exerciseSearchQuery = (q: string, muscle: string | null) =>
  queryOptions({
    queryKey: ["exercises", q, muscle],
    queryFn: () => {
      const params = new URLSearchParams({ limit: "60" });
      if (q.trim()) params.set("q", q.trim());
      if (muscle) params.set("muscle", muscle);
      return api<ExerciseSummary[]>(`/api/v1/exercises?${params}`);
    },
    staleTime: 5 * 60_000,
  });

export const musclesQuery = queryOptions({
  queryKey: ["muscles"],
  queryFn: () => api<string[]>("/api/v1/muscles"),
  staleTime: Infinity,
});

export { type ExerciseProgress, exerciseProgressQuery } from "./progress";

/** A new, empty plan; it becomes the active one when the user has none yet. */
export async function createPlan(document: PlanDocumentIn): Promise<PlanOut> {
  const plans = await getQueryClient().fetchQuery(plansQuery);
  let plan = await api<PlanOut>("/api/v1/plans", { method: "POST", json: { document } });
  if (!plans.some((p) => p.is_active)) {
    plan = await api<PlanOut>(`/api/v1/plans/${plan.id}/activate`, { method: "POST" });
    await getQueryClient().invalidateQueries({ queryKey: todayQuery.queryKey });
    await outdateExerciseList();
    await (await outdateProgress(getQueryClient())).asked;
  }
  getQueryClient().setQueryData(planQuery(plan.id).queryKey, plan);
  await getQueryClient().invalidateQueries({ queryKey: plansQuery.queryKey, exact: true });
  return plan;
}

export async function activatePlan(planId: string): Promise<PlanOut> {
  const plan = await api<PlanOut>(`/api/v1/plans/${planId}/activate`, { method: "POST" });
  const { asked } = await planChanged(planId);
  await asked;
  return plan;
}

/**
 * A plan was changed, or is the followed one now: what was worked out from it is asked for again,
 * and what is still on its way dropped, as `outdateProgress` does and says.
 */
export async function planChanged(planId: string): Promise<{ asked: Promise<unknown> }> {
  const client = getQueryClient();
  const workedOut: { queryKey: QueryKey; exact?: boolean }[] = [
    { queryKey: ["prepare", planId] },
    { queryKey: EXERCISES_KEY },
    { queryKey: todayQuery.queryKey },
    { queryKey: plansQuery.queryKey, exact: true },
  ];
  const [progress] = await Promise.all([
    outdateProgress(client), // the plan says which lifts are held
    ...workedOut.map((filter) => client.cancelQueries(filter)),
  ]);
  const others = workedOut.map((filter) => client.invalidateQueries(filter));
  return { asked: Promise.all([progress.asked, ...others]) };
}

/**
 * Delete a plan. The server keeps the workouts logged with it; which lifts are held, and so their
 * goals and pace, depend on the followed plan.
 */
export async function deletePlan(planId: string): Promise<void> {
  await deleteOnServer(`/api/v1/plans/${planId}`);
  const client = getQueryClient();
  client.removeQueries({ queryKey: planQuery(planId).queryKey });
  client.removeQueries({ queryKey: ["prepare", planId] });
  await Promise.all([
    outdateExerciseList(),
    client.invalidateQueries({ queryKey: plansQuery.queryKey, exact: true }),
    client.invalidateQueries({ queryKey: todayQuery.queryKey }),
    outdateProgress(client).then(({ asked }) => asked),
  ]);
}

/** Conflicts of undoing one revision: ids a later revision changed again (spec §9.2). */
export function revisionConflicts(planId: string, revisionId: string): Promise<string[]> {
  return api<string[]>(`/api/v1/plans/${planId}/revisions/${revisionId}/conflicts`);
}

/**
 * How long the plan's queue waits for one answer: to a change or an undo, with the CSRF token it may
 * need first, and to what it reads. Of all that is written only these have a limit: asked for again,
 * they are done once.
 */
export const planTimeLimit = () => AbortSignal.timeout(20_000);

/**
 * Undo one revision, recorded as a new one with the id `newId`: asked for again with that id, it is
 * done once. `seen`: agents' later changes that were on the screen, which "restore before" takes back
 * as well. For the plan's queue, which shows the answer.
 */
export function undoRevision(
  planId: string,
  revisionId: string,
  mode: "only_this" | "restore_before",
  newId: string,
  seen: string[] = [],
): Promise<UndoneOut> {
  return api<UndoneOut>(`/api/v1/plans/${planId}/revisions/${revisionId}/undo`, {
    method: "POST",
    signal: planTimeLimit(),
    json: { mode, revision_id: newId, ...(seen.length > 0 && { seen }) },
  });
}

// ---- Exercise library and progress screens

export type ExerciseIn = components["schemas"]["ExerciseIn"];

export const equipmentQuery = queryOptions({
  queryKey: ["equipment"],
  queryFn: () => api<string[]>("/api/v1/equipment"),
  staleTime: Infinity,
});

/** Create a private custom exercise; the library searches see it at once. */
export async function createExercise(body: ExerciseIn): Promise<ExerciseDetail> {
  const exercise = await api<ExerciseDetail>("/api/v1/exercises", { method: "POST", json: body });
  getQueryClient().setQueryData(exerciseQuery(exercise.slug).queryKey, exercise);
  getQueryClient().setQueryData(exerciseInListQuery(exercise.slug).queryKey, exercise);
  await getQueryClient().invalidateQueries({ queryKey: ["exercises"] });
  await outdateExerciseList();
  return exercise;
}

/** A DELETE where "not found" is fine: it was already deleted, say on another device. */
async function deleteOnServer(path: string): Promise<void> {
  try {
    await api<void>(path, { method: "DELETE" });
  } catch (error) {
    if (!(error instanceof ApiErrorClass && error.status === 404)) throw error;
  }
}

/** How long the user waits for the server's answer to a delete, on weak signal. */
const DELETE_PATIENCE_MS = 5_000;

/**
 * Delete a workout and its sets, on the server and on this device; also without signal. From here
 * on it is on this phone no more, and the DELETE is sent until the server answers it (the states
 * are in offline/marks.ts). Throws only if the server refuses, and then the workout is as it was,
 * or if this phone could not note the delete.
 */
export async function deleteSession(sessionId: string): Promise<void> {
  const client = getQueryClient();
  const ids = await inTurn(async () => {
    const all = await startDelete(sessionId, client.getQueryData<Me | null>(ME_KEY)?.id);
    holdBack(all);
    outdateAsks(); // an answer on its way may still count it
    return all;
  });
  // It is deleted; what is on screen catching up is not part of that.
  await refreshShown().catch(() => undefined);
  void client.invalidateQueries({ queryKey: ["local-workout"] });
  const answer = await sendDelete(ids[0]!, DELETE_PATIENCE_MS);
  if (answer === "refused") throw new Error("delete_refused");
}

// ---- Settings

/** "Download my data": all of it, as the server wrote it. */
export function exportMyData(): Promise<Blob> {
  return apiFile("/api/v1/me/export", { method: "POST" });
}

/**
 * Save the settings and put them in the cached `Me`. Everything computed from them on the
 * server (today's workout from the time zone, predictions from the timings) is asked again.
 */
export function saveSettings(settings: SettingsIn): Promise<void> {
  // One save at a time, in the order asked: a slow answer to an older save cannot land after
  // a newer one and put old settings back in the cache.
  const run = settingsSaves.then(() => putSettings(settings));
  settingsSaves = run.catch(() => {});
  return run;
}

let settingsSaves: Promise<void> = Promise.resolve();

async function putSettings(settings: SettingsIn): Promise<void> {
  const client = getQueryClient();
  const cached = () => client.getQueryData<Me | null>(ME_KEY);
  const asked = { user: cached()?.id };
  const saved = await api<Settings>("/api/v1/me/settings", { method: "PUT", json: settings });
  const me = cached();
  let unitsChanged = false;
  if (me && me.id === asked.user) {
    // Progress answers carry figures in the unit they were asked in and do not say which: after a
    // change of unit they are dropped, never shown under the new one.
    unitsChanged = me.settings.units !== saved.units;
    if (unitsChanged) client.removeQueries({ queryKey: PROGRESS_KEY });
    const updated = { ...me, settings: saved };
    await rememberUser(updated, asked);
    client.setQueryData(ME_KEY, updated);
  }
  const progress = await outdateProgress(client);
  // Asked at once, so that the figures the phone keeps for Today are in the new unit too.
  if (unitsChanged) void client.prefetchQuery(boardQuery(null));
  for (const key of [["today"], ["prepare"], ["plans"]]) {
    await client.invalidateQueries({ queryKey: key });
  }
  await outdateExerciseList(); // the weight steps
  await progress.asked;
}

/** Give consent to pain scores (health data, spec §11). */
export async function giveHealthConsent(): Promise<void> {
  await api<void>("/api/v1/me/consent/health", { method: "POST" });
  await getQueryClient().fetchQuery({ ...meQuery, staleTime: 0 });
}
