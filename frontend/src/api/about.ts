// About you: what the person's agents know about them, and the consent for Pain and limits. Kept in
// memory only, never on the device: it can hold health data, and without signal nothing here could
// be changed. The service worker stores no answer of the API (vite.config.ts).
import { queryOptions } from "@tanstack/react-query";

import { api, getQueryClient, ME_KEY, type Me } from "./client";
import type { components } from "./schema";

export type About = components["schemas"]["About"];
export type Answer = components["schemas"]["Answer"];
export type Topic = components["schemas"]["Topic"];
type LimitsConsent = components["schemas"]["LimitsConsent"];

const ABOUT_PATH = "/api/v1/me/about";

export const aboutQuery = queryOptions({
  queryKey: ["about"],
  queryFn: () => api<About>(ABOUT_PATH),
});

/**
 * Whether Pain and limits is on, and nothing else. For Settings with agents switched off, where
 * there is no page to turn it off on. Not a field of `Me`: that is kept on the device.
 */
export const limitsConsentQuery = queryOptions({
  queryKey: ["limits-consent"],
  queryFn: () => api<LimitsConsent>(`${ABOUT_PATH}/consent`),
});

/** Who is signed in. Noted before a change is sent: the answer may come when somebody else is. */
const signedIn = () => getQueryClient().getQueryData<Me | null>(ME_KEY)?.id;

/**
 * Show what a change did at once, then ask the server how everything is now. Not if `asker` is no
 * longer the one signed in: what is cached then is another person's.
 */
function changed(asker: string | undefined, change: (about: About) => About): void {
  if (signedIn() !== asker) return;
  const client = getQueryClient();
  client.setQueryData(aboutQuery.queryKey, (about) => about && change(about));
  void client.invalidateQueries(aboutQuery);
}

const without = (about: About, topic: Topic) => about.answers.filter((answer) => answer.topic !== topic);

const ORDER: Topic[] = ["goal", "experience", "days", "place", "likes", "limits"];

function put(asker: string | undefined, answer: Answer): void {
  changed(asker, (about) => ({
    ...about,
    answers: [...without(about, answer.topic), answer].sort(
      (a, b) => ORDER.indexOf(a.topic) - ORDER.indexOf(b.topic),
    ),
  }));
}

/** Ask anew: what is on the screen is out of date. */
export const outdateAbout = () => getQueryClient().invalidateQueries(aboutQuery);

/** `version`: of the answer that was read, null if there was none. 409 `about_changed` if stale. */
export async function writeAnswer(topic: Topic, text: string, version: string | null): Promise<void> {
  const asker = signedIn();
  put(asker, await api<Answer>(ABOUT_PATH, { method: "PUT", json: { topic, text, version } }));
}

export async function putBack(topic: Topic, version: string): Promise<void> {
  const asker = signedIn();
  put(asker, await api<Answer>(`${ABOUT_PATH}/put-back`, { method: "POST", json: { topic, version } }));
}

/** `version`: of the answer on the screen. 409 `about_changed` if there is another one by now. */
export async function clearAnswer(topic: Topic, version: string): Promise<void> {
  const asker = signedIn();
  await api<void>(ABOUT_PATH, { method: "DELETE", json: { topic, version } });
  changed(asker, (about) => ({ ...about, answers: without(about, topic) }));
}

/** The person has had these on the screen. */
export async function markSeen(versions: string[]): Promise<void> {
  const asker = signedIn();
  await api<void>(`${ABOUT_PATH}/seen`, { method: "POST", json: { versions } });
  if (signedIn() !== asker) return;
  // Not asked for anew: a server that still called them new would be told again and again.
  getQueryClient().setQueryData(
    aboutQuery.queryKey,
    (about) =>
      about && {
        ...about,
        answers: about.answers.map((answer) =>
          versions.includes(answer.version) ? { ...answer, seen: true } : answer,
        ),
      },
  );
}

export async function giveLimitsConsent(): Promise<void> {
  const asker = signedIn();
  await api<void>(`${ABOUT_PATH}/consent`, { method: "POST" });
  changed(asker, (about) => ({ ...about, limits_consent: true }));
}

export async function withdrawLimitsConsent(): Promise<void> {
  const asker = signedIn();
  await api<void>(`${ABOUT_PATH}/consent`, { method: "DELETE" });
  if (signedIn() !== asker) return;
  const client = getQueryClient();
  client.setQueryData(limitsConsentQuery.queryKey, { limits: false });
  void client.invalidateQueries(limitsConsentQuery);
  changed(asker, (about) => ({ answers: without(about, "limits"), limits_consent: false }));
}
