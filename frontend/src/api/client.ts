// The one way the app talks to the API.
//
// - Cookies: the session cookie `gt_session` is HttpOnly, so the browser sends it for us
//   (`credentials: "same-origin"`); the app never sees it.
// - CSRF: every non-GET request carries `X-CSRF-Token`, read from the cached `Me`.
// - Errors: the API answers `{"error": {"code", "detail"}}`; we throw `ApiErrorClass` with the
//   code, which screens translate. A 401 means the session ended: go to sign-in.
// - Weights: the API sends kg as decimal strings ("61.235") and accepts number | string. The
//   app keeps kg as strings end to end (see lib/units.ts `kgString`), so no float ever drifts.
import { QueryClient } from "@tanstack/react-query";

import { rememberedUser, rememberUser } from "../offline/db";
import { forgetPlanQueues } from "./planQueues";
import type { components } from "./schema";

export type Me = components["schemas"]["Me"];

export const ME_KEY = ["me"] as const;

export class ApiErrorClass extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail: unknown;
  /** How long the server asks to wait before trying again (a 429), if it said. */
  readonly retryAfterMs: number | null;

  constructor(
    code: string,
    status: number,
    detail: unknown = null,
    retryAfterMs: number | null = null,
  ) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Thrown when the request never got an answer (offline, server down). */
export const NETWORK_ERROR = "network";

export const isNetworkError = (error: unknown) =>
  error instanceof ApiErrorClass && error.code === NETWORK_ERROR;

/**
 * The server did not say: no connection, or too many requests just now (429). A read then answers
 * with what this phone has, so a workout goes on.
 */
export const isNoAnswer = (error: unknown) =>
  isNetworkError(error) || (error instanceof ApiErrorClass && error.status === 429);

const PUBLIC_PATHS = ["/sign-in", "/auth/verify", "/privacy"];

// "offlineFirst": the first attempt runs even when the browser says it is offline (the default,
// "online", would pause it until the network returns, so starting a workout offline hung). The
// app answers offline itself: the remembered user, today's kept answer, prepared workouts in
// IndexedDB. Retries still pause while offline, so a query with no offline answer (and retries
// left) shows its loading state until the network is back, rather than an error.
let queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: "offlineFirst" },
    mutations: { networkMode: "offlineFirst" },
  },
});

/** The app's query cache. Tests swap in a fresh one per test. */
export function getQueryClient(): QueryClient {
  return queryClient;
}

export function setQueryClient(client: QueryClient): void {
  queryClient = client;
  shownTo = undefined;
}

/** Whose answers the query cache has. */
let shownTo: string | undefined;

/**
 * `me` is who this tab shows from now on. Answers for someone else before them go: what is on
 * screen is asked again. Not an open workout, which leaves the screen by its owner.
 */
export function showTo(me: Me): void {
  const before = shownTo;
  shownTo = me.id;
  queryClient.setQueryData(ME_KEY, me); // first: what is asked again goes by their settings
  if (before !== undefined && before !== me.id) {
    forgetPlanQueues(queryClient);
    const theirs = ({ queryKey: [key] }: { queryKey: readonly unknown[] }) =>
      key !== ME_KEY[0] && key !== "workout";
    void queryClient.resetQueries({ predicate: theirs });
  }
}

/** `me` is signed in here now: on this phone (`rememberUser`), then in this tab. */
export async function signedInAs(me: Me, asked?: { user: string | undefined }): Promise<Me> {
  await rememberUser(me, asked);
  showTo(me);
  return me;
}

export interface ApiInit extends Omit<RequestInit, "body"> {
  /** Sent as JSON. */
  json?: unknown;
  /** On 401, throw instead of going to sign-in (the `Me` query uses this to learn "signed out"). */
  allowUnauthenticated?: boolean;
}

/** Full-page navigation, behind an object so tests can watch it (jsdom cannot navigate). */
export const browser = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

function redirectToSignIn(): void {
  queryClient.setQueryData(ME_KEY, null);
  if (!PUBLIC_PATHS.includes(window.location.pathname)) {
    browser.assign("/sign-in");
  }
}

/** `Retry-After` in ms. Our API sends whole seconds; the header's date form is left out. */
function retryAfterMs(response: Response): number | null {
  const seconds = response.headers.get("Retry-After");
  return seconds !== null && /^\d+$/.test(seconds) ? Number(seconds) * 1000 : null;
}

async function readError(response: Response): Promise<ApiErrorClass> {
  const wait = retryAfterMs(response);
  try {
    const body = (await response.json()) as { error?: { code?: string; detail?: unknown } };
    if (body.error?.code) {
      return new ApiErrorClass(body.error.code, response.status, body.error.detail ?? null, wait);
    }
  } catch {
    // Not our JSON envelope (a proxy error page, say): fall through.
  }
  return new ApiErrorClass("http_error", response.status, null, wait);
}

/**
 * Ask who is signed in, and store the answer on this phone and in the cache: the one way to do so.
 * Throws if the answer comes too late, when someone signed out or in meanwhile (`rememberUser`),
 * and when `signal` ends the wait.
 */
export async function fetchMe(signal?: AbortSignal): Promise<Me> {
  const asked = { user: (await rememberedUser())?.id };
  const me = await api<Me>("/api/v1/auth/me", { allowUnauthenticated: true, signal });
  return signedInAs(me, asked);
}

/**
 * The CSRF token from the cached `Me`. A `Me` remembered offline has none (no token is stored on
 * the device): ask the server again before the write, so it does not fail with a 403. None if it
 * is someone else by now: the write is not theirs. `signal` is the write's own: what limits its time
 * limits this too.
 */
async function csrfToken(signal?: AbortSignal): Promise<string | null> {
  const me = queryClient.getQueryData<Me | null>(ME_KEY);
  if (!me) return null;
  if (me.csrf_token) return me.csrf_token;
  try {
    const fresh = await fetchMe(signal);
    return fresh.id === me.id ? fresh.csrf_token : null;
  } catch {
    return null; // still offline or signed out: the write fails on its own terms
  }
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const response = await request(path, init);
  if (response.status === 204 || response.status === 202) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

/** `api` for an answer that is not read here, but saved as it came: a download. */
export async function apiFile(path: string, init: ApiInit = {}): Promise<Blob> {
  const response = await request(path, init);
  try {
    return await response.blob();
  } catch {
    throw new ApiErrorClass(NETWORK_ERROR, 0); // the connection was lost halfway
  }
}

async function request(path: string, init: ApiInit): Promise<Response> {
  const { json, allowUnauthenticated = false, headers: extraHeaders, ...rest } = init;
  const method = (rest.method ?? "GET").toUpperCase();
  const headers = new Headers(extraHeaders);
  headers.set("Accept", "application/json");
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD") {
    const token = await csrfToken(rest.signal ?? undefined);
    if (token) {
      headers.set("X-CSRF-Token", token);
    }
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...rest,
      method,
      headers,
      credentials: "same-origin",
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  } catch {
    throw new ApiErrorClass(NETWORK_ERROR, 0);
  }

  if (!response.ok) {
    const error = await readError(response);
    if (response.status === 401 && !allowUnauthenticated) {
      redirectToSignIn();
    }
    throw error;
  }
  return response;
}
