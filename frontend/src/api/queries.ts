// Query and mutation definitions shared by screens. Server state lives in TanStack Query;
// `Me` (who is signed in, their settings and CSRF token) is cached under ME_KEY.
import { queryOptions } from "@tanstack/react-query";

import { api, ApiErrorClass, getQueryClient, ME_KEY, type Me } from "./client";
import type { components } from "./schema";

export type Settings = components["schemas"]["SettingsOut"];
export type SettingsIn = components["schemas"]["SettingsIn"];
export type Providers = components["schemas"]["Providers"];

/** The signed-in user, or null when signed out. */
export const meQuery = queryOptions({
  queryKey: ME_KEY,
  queryFn: async (): Promise<Me | null> => {
    try {
      return await api<Me>("/api/v1/auth/me", { allowUnauthenticated: true });
    } catch (error) {
      if (error instanceof ApiErrorClass && error.status === 401) return null;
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
  const me = await api<Me>("/api/v1/auth/email/verify", { method: "POST", json: { token } });
  getQueryClient().setQueryData(ME_KEY, me);
  return me;
}

export async function startDemo(): Promise<Me> {
  const me = await api<Me>("/api/v1/demo", { method: "POST" });
  getQueryClient().setQueryData(ME_KEY, me);
  return me;
}

export async function signOut(): Promise<void> {
  try {
    await api<void>("/api/v1/auth/logout", { method: "POST", allowUnauthenticated: true });
  } finally {
    // Whatever the server said, this device is signed out: drop every cached answer.
    const client = getQueryClient();
    client.clear();
    client.setQueryData(ME_KEY, null);
  }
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
