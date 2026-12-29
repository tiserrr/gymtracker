// About you: what the person's agents know about them, and the consent for Pain and limits. Kept in
// memory only, never on the device: it can hold health data, and without signal nothing here could
// be changed. The service worker stores no answer of the API (vite.config.ts).
import { queryOptions } from "@tanstack/react-query";

import { api, getQueryClient } from "./client";
import type { components } from "./schema";

export type About = components["schemas"]["About"];
export type Answer = components["schemas"]["Answer"];
export type Topic = components["schemas"]["Topic"];

const ABOUT_PATH = "/api/v1/me/about";

export const aboutQuery = queryOptions({
  queryKey: ["about"],
  queryFn: () => api<About>(ABOUT_PATH),
});

/** Show what a change did at once, then ask the server how everything is now. */
function changed(change: (about: About) => About): void {
  const client = getQueryClient();
  client.setQueryData(aboutQuery.queryKey, (about) => about && change(about));
  void client.invalidateQueries(aboutQuery);
}

const without = (about: About, topic: Topic) => about.answers.filter((answer) => answer.topic !== topic);

const ORDER: Topic[] = ["goal", "experience", "days", "place", "likes", "limits"];

function put(answer: Answer): void {
  changed((about) => ({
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
  put(await api<Answer>(ABOUT_PATH, { method: "PUT", json: { topic, text, version } }));
}

export async function putBack(topic: Topic, version: string): Promise<void> {
  put(await api<Answer>(`${ABOUT_PATH}/put-back`, { method: "POST", json: { topic, version } }));
}

export async function clearAnswer(topic: Topic): Promise<void> {
  await api<void>(ABOUT_PATH, { method: "DELETE", json: { topic } });
  changed((about) => ({ ...about, answers: without(about, topic) }));
}

/** The person has had these on the screen. */
export async function markSeen(versions: string[]): Promise<void> {
  await api<void>(`${ABOUT_PATH}/seen`, { method: "POST", json: { versions } });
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
  await api<void>(`${ABOUT_PATH}/consent`, { method: "POST" });
  changed((about) => ({ ...about, limits_consent: true }));
}

export async function withdrawLimitsConsent(): Promise<void> {
  await api<void>(`${ABOUT_PATH}/consent`, { method: "DELETE" });
  changed((about) => ({ answers: without(about, "limits"), limits_consent: false }));
}
