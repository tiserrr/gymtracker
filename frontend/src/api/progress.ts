// What the Progress screen asks the server, and the one way to make it all stale. Every key starts
// with "progress": a synced, fixed or deleted workout (offline/sync.ts), the settings and the
// health consent already go by that prefix.
import { keepPreviousData, type QueryClient, queryOptions } from "@tanstack/react-query";

import { api, ApiErrorClass } from "./client";
import type { components } from "./schema";

type Schemas = components["schemas"];

export type PeriodKey = "4w" | "12w" | "1y" | "all";

/** An answer says which period it is for, so that it keeps its words while another one loads. */
export type Strength = Schemas["Strength"] & { period: PeriodKey };
export type ExerciseProgress = Schemas["ExerciseProgress"] & { period?: PeriodKey };

export const PROGRESS_KEY = ["progress"] as const;

/** Every view and lift is asked again where shown, and when next shown elsewhere. */
export function outdateProgress(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: PROGRESS_KEY });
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

/** The Wall or Plates view. An old answer stays on screen only for the same lift. */
function liftViewQuery<T>(view: "wall" | "plates", period: PeriodKey, lift?: string) {
  const params = new URLSearchParams({ period, ...(lift ? { slug: lift } : {}) });
  return queryOptions({
    queryKey: [...PROGRESS_KEY, view, period, lift ?? null],
    queryFn: async (): Promise<T & { period: PeriodKey }> => ({
      ...(await api<T>(`/api/v1/progress/${view}?${params}`)),
      period,
    }),
    staleTime: STALE_MS,
    retry: unlessMissing,
    placeholderData: (previous, query) => (query?.queryKey[3] === (lift ?? null) ? previous : undefined),
  });
}

export const wallQuery = (period: PeriodKey, lift?: string) =>
  liftViewQuery<Schemas["WallView"]>("wall", period, lift);

export const platesQuery = (period: PeriodKey, lift?: string) =>
  liftViewQuery<Schemas["PlatesView"]>("plates", period, lift);

/** One lift. Without a period, its whole history (the exercise page, "last time" in a plan). */
export const exerciseProgressQuery = (slug: string, period?: PeriodKey) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "exercise", slug, ...(period ? [period] : [])],
    queryFn: async (): Promise<ExerciseProgress> => {
      const path = `/api/v1/progress/exercises/${encodeURIComponent(slug)}`;
      const answer = await api<Schemas["ExerciseProgress"]>(period ? `${path}?period=${period}` : path);
      return period ? { ...answer, period } : answer;
    },
    staleTime: STALE_MS,
    // Never another lift's figures under a new name.
    placeholderData: (previous, query) => (query?.queryKey[2] === slug ? previous : undefined),
  });
