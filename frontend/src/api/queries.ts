// Query and mutation definitions shared by screens. Server state lives in TanStack Query;
// `Me` (who is signed in, their settings and CSRF token) is cached under ME_KEY.
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";

import { clearOfflineData, rememberedUser, rememberUser } from "../offline/db";
import { dropAllHealthData, inTurn, startDelete, type Unsynced, unsynced } from "../offline/queue";
import { type Ask, ask, outdateAsks } from "../offline/asks";
import { beingDeleted } from "../offline/marks";
import { sendDelete, syncer } from "../offline/sync";
import { holdBack } from "../offline/unsaved";
import {
  BOARD_KEY,
  type Chosen,
  keepBoard,
  keepToday,
  keptBoard,
  keptToday,
  refreshShown,
  userDate,
} from "../offline/today";
import { forgetPlanQueues } from "./planQueues";
import { noteSource } from "./savedHere";
import {
  api,
  ApiErrorClass,
  fetchMe,
  getQueryClient,
  isNetworkError,
  ME_KEY,
  type Me,
  showTo,
  signedInAs,
} from "./client";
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
      const remembered = isNetworkError(error) ? await rememberedUser() : undefined;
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

export function startEmailSignIn(email: string): Promise<void> {
  return api<void>("/api/v1/auth/email/start", { method: "POST", json: { email } });
}

/** Spend an emailed link; on success the session cookie is set and `Me` is cached. */
export async function verifyEmailToken(token: string): Promise<Me> {
  return signedInAs(
    await api<Me>("/api/v1/auth/email/verify", { method: "POST", json: { token } }),
  );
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
      const kept = isNetworkError(error) ? await keptToday(date) : null;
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
        const kept = isNetworkError(error) ? await keptBoard(chosen) : null;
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
 * `plan` as the server has it now. What is in memory was prepared from another revision of it if
 * the plan was changed in another tab or on another device: that counts as old from here on,
 * however new it is, and is asked for again where it is on the screen.
 */
export function prepareAgain(plan: PlanOut): void {
  void getQueryClient().invalidateQueries({
    queryKey: ["prepare", plan.id],
    predicate: ({ state }) => {
      const answer = state.data as PreparedWorkout | undefined;
      return !!answer && answer.session_template.plan_revision_id !== plan.revision_id;
    },
  });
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
  const plan = await api<PlanOut>("/api/v1/plans/import", { method: "POST", json: { document } });
  sample.planId = plan.id;
  return activateSample(sample, plan.id);
}

async function activateSample(sample: Sample, planId: string): Promise<PlanOut> {
  const plan = await api<PlanOut>(`/api/v1/plans/${planId}/activate`, { method: "POST" });
  delete sample.planId; // done: asked for later, it is a new one
  await getQueryClient().invalidateQueries({ queryKey: todayQuery.queryKey });
  return plan;
}

// ---- Plans and the exercise library (plan editor)

export type ExerciseSummary = components["schemas"]["ExerciseSummary"];
export type ExerciseDetail = components["schemas"]["ExerciseDetail"];
export type RevisionSummary = components["schemas"]["RevisionSummary"];
export type ExerciseProgress = components["schemas"]["ExerciseProgress"];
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

/** One exercise (its name, muscles, substitutes). Library text rarely changes. */
export const exerciseQuery = (slug: string) =>
  queryOptions({
    queryKey: ["exercise", slug],
    queryFn: () => api<ExerciseDetail>(`/api/v1/exercises/${encodeURIComponent(slug)}`),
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

export const exerciseProgressQuery = (slug: string) =>
  queryOptions({
    queryKey: ["progress", "exercise", slug],
    queryFn: () => api<ExerciseProgress>(`/api/v1/progress/exercises/${encodeURIComponent(slug)}`),
    staleTime: 60_000,
  });

/** A new, empty plan; it becomes the active one when the user has none yet. */
export async function createPlan(document: PlanDocumentIn): Promise<PlanOut> {
  const plans = await getQueryClient().fetchQuery(plansQuery);
  let plan = await api<PlanOut>("/api/v1/plans", { method: "POST", json: { document } });
  if (!plans.some((p) => p.is_active)) {
    plan = await api<PlanOut>(`/api/v1/plans/${plan.id}/activate`, { method: "POST" });
    await getQueryClient().invalidateQueries({ queryKey: todayQuery.queryKey });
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
 * A plan was changed, or is the followed one now: what was worked out from it is asked for again
 * where it is on the screen, and when it is next shown elsewhere. An answer still on its way is
 * from before the change, so it is dropped: arriving late, it would count as new. Resolves once
 * nothing old counts as new any more; `asked` once the new answers are there.
 */
export async function planChanged(planId: string): Promise<{ asked: Promise<unknown> }> {
  const client = getQueryClient();
  const workedOut: { queryKey: QueryKey; exact?: boolean }[] = [
    { queryKey: ["prepare", planId] },
    { queryKey: BOARD_KEY },
    { queryKey: todayQuery.queryKey },
    { queryKey: plansQuery.queryKey, exact: true },
  ];
  await Promise.all(workedOut.map((filter) => client.cancelQueries(filter)));
  return { asked: Promise.all(workedOut.map((filter) => client.invalidateQueries(filter))) };
}

/** Delete a plan. The server keeps the workouts logged with it, so progress is unchanged. */
export async function deletePlan(planId: string): Promise<void> {
  await deleteOnServer(`/api/v1/plans/${planId}`);
  const client = getQueryClient();
  client.removeQueries({ queryKey: planQuery(planId).queryKey });
  client.removeQueries({ queryKey: ["prepare", planId] });
  await Promise.all([
    client.invalidateQueries({ queryKey: plansQuery.queryKey, exact: true }),
    client.invalidateQueries({ queryKey: todayQuery.queryKey }),
    client.invalidateQueries({ queryKey: ["progress", "overview"] }), // "planned" per week
  ]);
}

/** Conflicts of undoing one revision: ids a later revision changed again (spec §9.2). */
export function revisionConflicts(planId: string, revisionId: string): Promise<string[]> {
  return api<string[]>(`/api/v1/plans/${planId}/revisions/${revisionId}/conflicts`);
}

/** Undo one revision (recorded as a new one). For the plan's queue, which shows the answer. */
export function undoRevision(
  planId: string,
  revisionId: string,
  mode: "only_this" | "restore_before",
): Promise<PlanOut> {
  return api<PlanOut>(`/api/v1/plans/${planId}/revisions/${revisionId}/undo`, {
    method: "POST",
    json: { mode },
  });
}

// ---- Exercise library and progress screens

export type ExerciseIn = components["schemas"]["ExerciseIn"];
export type TrainedExercise = components["schemas"]["TrainedExercise"];
export type Overview = components["schemas"]["Overview"];

export const equipmentQuery = queryOptions({
  queryKey: ["equipment"],
  queryFn: () => api<string[]>("/api/v1/equipment"),
  staleTime: Infinity,
});

/** Create a private custom exercise; the library searches see it at once. */
export async function createExercise(body: ExerciseIn): Promise<ExerciseDetail> {
  const exercise = await api<ExerciseDetail>("/api/v1/exercises", { method: "POST", json: body });
  getQueryClient().setQueryData(exerciseQuery(exercise.slug).queryKey, exercise);
  await getQueryClient().invalidateQueries({ queryKey: ["exercises"] });
  return exercise;
}

/** Every exercise the user has trained, most recent first, with its newest point. */
export const trainedExercisesQuery = queryOptions({
  queryKey: ["progress", "trained"],
  queryFn: () => api<TrainedExercise[]>("/api/v1/progress/exercises"),
  staleTime: 60_000,
});

/** Workouts done against planned, per week (oldest first). */
export const overviewQuery = (weeks = 8) =>
  queryOptions({
    queryKey: ["progress", "overview", weeks],
    queryFn: async () => {
      const overview = await api<Overview>(`/api/v1/progress/overview?weeks=${weeks}`);
      return withoutRecent(overview, await beingDeleted());
    },
    staleTime: 60_000,
  });

/** The latest workouts without those being deleted, which the server may still list. */
const withoutRecent = (overview: Overview, leaving: ReadonlySet<string>): Overview => ({
  ...overview,
  recent_sessions: overview.recent_sessions.filter(({ id }) => !leaving.has(id)),
});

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
  client.setQueriesData<Overview>({ queryKey: ["progress", "overview"] }, (overview) =>
    overview && withoutRecent(overview, new Set(ids)),
  );
  const answer = await sendDelete(ids[0]!, DELETE_PATIENCE_MS);
  if (answer === "refused") throw new Error("delete_refused");
}

// ---- Settings

/** "Download my data": a plain link, so the browser saves the file the server names. */
export const EXPORT_URL = "/api/v1/me/export";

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
  if (me && me.id === asked.user) {
    const updated = { ...me, settings: saved };
    await rememberUser(updated, asked);
    client.setQueryData(ME_KEY, updated);
  }
  for (const key of [["today"], ["prepare"], ["plans"], ["progress"]]) {
    await client.invalidateQueries({ queryKey: key });
  }
}

/** Give consent to pain scores (health data, spec §11). */
export async function giveHealthConsent(): Promise<void> {
  await api<void>("/api/v1/me/consent/health", { method: "POST" });
  await getQueryClient().fetchQuery({ ...meQuery, staleTime: 0 });
}
