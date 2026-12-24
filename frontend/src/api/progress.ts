// What the Progress screen asks the server, and the one way to make it all stale. Every key starts
// with "progress": a synced, fixed or deleted workout (offline/sync.ts), the settings and the
// health consent already go by that prefix.
import { keepPreviousData, type QueryClient, queryOptions } from "@tanstack/react-query";

import { deletedHere, onServerAgain } from "../offline/marks";
import { api, ApiErrorClass, getQueryClient } from "./client";
import type { components } from "./schema";

type Schemas = components["schemas"];

export type PeriodKey = "4w" | "12w" | "1y" | "all";

/** An answer says which period it is for, so that it keeps its words while another one loads. */
export type Strength = Schemas["Strength"] & { period: PeriodKey };
export type ExerciseProgress = Schemas["ExerciseProgress"] & { period?: PeriodKey };

export const PROGRESS_KEY = ["progress"] as const;

/**
 * Every view and lift, and Today's figures, are asked again where shown, and when next shown
 * elsewhere. An answer still on its way is from before the change, so it is dropped: arriving late,
 * it would count as new. Resolves once nothing old counts as new any more; `asked` once the new
 * answers are there.
 */
export async function outdateProgress(client: QueryClient): Promise<{ asked: Promise<void> }> {
  await client.cancelQueries({ queryKey: PROGRESS_KEY });
  return { asked: client.invalidateQueries({ queryKey: PROGRESS_KEY }) };
}

const STALE_MS = 60_000;

/** A lift that is not there is not asked again; a dropped request is, as other queries do. */
export const unlessMissing = (failed: number, error: Error) =>
  !(error instanceof ApiErrorClass && error.status === 404) && failed < 3;

export const strengthQuery = (period: PeriodKey) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "strength", period],
    queryFn: async (): Promise<Strength> => ({
      ...(await api<Schemas["Strength"]>(`/api/v1/progress/strength?period=${period}`)),
      period,
    }),
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });

/**
 * Ask for a list of workouts. One deleted here is left out of it on screen (`useDeletedWorkouts`)
 * until an answer asked for after the delete has it again: another device still had it open.
 */
async function askWorkouts<T>(path: string, idsIn: (answer: T) => string[]): Promise<T> {
  const deletedThen = await deletedHere();
  const answer = await api<T>(path);
  const ids = idsIn(answer);
  if (ids.some((id) => deletedThen.has(id))) {
    await onServerAgain(ids, deletedThen);
    void getQueryClient().invalidateQueries({ queryKey: DELETED_KEY });
  }
  return answer;
}

/** The workouts deleted on this phone; under "local-workout", which a delete makes stale. */
export const DELETED_KEY = ["local-workout", "deleted"] as const;

/** The Wall or Plates view. An old answer stays on screen only for the same lift. */
function liftViewQuery<T>(
  view: "wall" | "plates",
  period: PeriodKey,
  lift: string | undefined,
  ask: (path: string) => Promise<T> = api,
) {
  const params = new URLSearchParams({ period, ...(lift ? { slug: lift } : {}) });
  return queryOptions({
    queryKey: [...PROGRESS_KEY, view, period, lift ?? null],
    queryFn: async (): Promise<T & { period: PeriodKey }> => ({
      ...(await ask(`/api/v1/progress/${view}?${params}`)),
      period,
    }),
    staleTime: STALE_MS,
    retry: unlessMissing,
    placeholderData: (previous, query) => (query?.queryKey[3] === (lift ?? null) ? previous : undefined),
  });
}

export const wallQuery = (period: PeriodKey, lift?: string) =>
  liftViewQuery<Schemas["WallView"]>("wall", period, lift, (path) =>
    askWorkouts(path, ({ stacks }) => stacks.map((stack) => stack.session_id)),
  );

export const platesQuery = (period: PeriodKey, lift?: string) =>
  liftViewQuery<Schemas["PlatesView"]>("plates", period, lift);

export type Span = "month" | "4w" | "12w" | "1y";
export type Comparison = Schemas["Comparison"] & { span: Span };
export type TimeAnswer = Schemas["TimeView"] & { period: PeriodKey; workout?: string };

export const compareQuery = (span: Span) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "compare", span],
    queryFn: async (): Promise<Comparison> => ({
      ...(await api<Schemas["Comparison"]>(`/api/v1/progress/compare?span=${span}`)),
      span,
    }),
    staleTime: STALE_MS,
    retry: unlessMissing,
    placeholderData: keepPreviousData,
  });

/** A workout name to narrow Time to, and the id of a workout done under it. Only the id goes in
 * the address: addresses are logged, and a name is free text. */
export type PickedWorkout = { name: string; like: string };

export const timeQuery = (period: PeriodKey, picked?: PickedWorkout) => {
  const workout = picked?.name;
  const ask = (like?: string) =>
    askWorkouts<Schemas["TimeView"]>(
      `/api/v1/progress/time?${new URLSearchParams({ period, ...(like ? { like } : {}) })}`,
      ({ workouts }) => workouts.map((row) => row.session_id),
    );
  return queryOptions({
    queryKey: [...PROGRESS_KEY, "time", period, workout ?? null, picked?.like ?? null],
    queryFn: async (): Promise<TimeAnswer> => {
      let answer = await ask(picked?.like);
      // Nothing under a name the answer still offers: the workout asked by was deleted meanwhile.
      const next = answer.usual.find((row) => row.workout_name === workout)?.session_id;
      if (!answer.workouts.length && next && next !== picked?.like) answer = await ask(next);
      return { ...answer, period, workout };
    },
    staleTime: STALE_MS,
    retry: unlessMissing,
    // As with a lift: never another workout's figures under a new choice.
    placeholderData: (previous, query) => (query?.queryKey[3] === (workout ?? null) ? previous : undefined),
  });
};

export const recordsQuery = queryOptions({
  queryKey: [...PROGRESS_KEY, "records"],
  queryFn: () =>
    askWorkouts<Schemas["RecordsView"]>("/api/v1/progress/records", ({ records }) =>
      records.map((row) => row.session_id),
    ),
  staleTime: STALE_MS,
  retry: unlessMissing,
});

/** A past month's page, "2026-11". */
export const monthQuery = (month: string) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "month", month],
    queryFn: () =>
      askWorkouts<Schemas["MonthPage"]>(`/api/v1/progress/months/${encodeURIComponent(month)}`, ({ stacks }) =>
        stacks.map((stack) => stack.session_id),
      ),
    staleTime: STALE_MS,
    retry: (failed, error: Error) => !noSuchMonth(error) && failed < 3,
  });

/** An address with no page: a month without one (404), or no month at all (422). */
export const noSuchMonth = (error: Error | null) =>
  error instanceof ApiErrorClass && (error.status === 404 || error.status === 422);

/** One lift. Without a period, its whole history (the exercise page, "last time" in a plan). */
export const exerciseProgressQuery = (slug: string, period?: PeriodKey) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "exercise", slug, ...(period ? [period] : [])],
    queryFn: async (): Promise<ExerciseProgress> => {
      const path = `/api/v1/progress/exercises/${encodeURIComponent(slug)}`;
      const answer = await askWorkouts<Schemas["ExerciseProgress"]>(
        period ? `${path}?period=${period}` : path,
        ({ sessions }) => sessions.map((session) => session.session_id),
      );
      return period ? { ...answer, period } : answer;
    },
    staleTime: STALE_MS,
    // Never another lift's figures under a new name.
    placeholderData: (previous, query) => (query?.queryKey[2] === slug ? previous : undefined),
  });
