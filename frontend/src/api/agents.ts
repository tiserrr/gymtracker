// The person's agents and what they did. Kept in memory only, never on the device: without signal
// nothing here could be changed, and a kept list would show access that may have ended.
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api, getQueryClient } from "./client";
import type { components } from "./schema";

export type Connections = components["schemas"]["Connections"];
export type Connection = components["schemas"]["Connection"];
export type ActivityLine = components["schemas"]["ActivityLine"];
export type ActivityPage = components["schemas"]["ActivityPage"];
export type Scope = components["schemas"]["Scope"];

const AGENTS_KEY = ["agents"] as const;

export const connectionsQuery = queryOptions({
  queryKey: [...AGENTS_KEY, "connections"],
  queryFn: () => api<Connections>("/api/v1/agents/connections"),
});

/** What the agents did, newest first, or only one of them. */
export const activityQuery = (connectionId: string | undefined, limit: number) =>
  infiniteQueryOptions({
    queryKey: [...AGENTS_KEY, "activity", connectionId ?? null, limit],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (connectionId) params.set("connection_id", connectionId);
      if (pageParam) params.set("before", pageParam);
      return api<ActivityPage>(`/api/v1/agents/activity?${params}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.more,
  });

/** Everything about agents is asked for anew where it is on the screen. */
export const outdateAgents = () => getQueryClient().invalidateQueries({ queryKey: AGENTS_KEY });

/** Take away what is not in `keep`. The server says what is left: it can be less than asked for. */
export async function reducePermissions(id: string, keep: Scope[]): Promise<void> {
  const { scopes } = await api<components["schemas"]["Permissions"]>(
    `/api/v1/agents/connections/${id}`,
    { method: "PATCH", json: { scopes: keep } },
  );
  await changeKept((all) => all.map((one) => (one.id === id ? { ...one, scopes } : one)));
}

export const disconnectAgent = (id: string) =>
  api<void>(`/api/v1/agents/connections/${id}`, { method: "DELETE" });

/** Out of the list at once, before the server is asked again. */
export const forgetAgent = (id: string) => changeKept((all) => all.filter((one) => one.id !== id));

async function changeKept(change: (all: Connection[]) => Connection[]): Promise<void> {
  const client = getQueryClient();
  // An answer still on its way may be older than this change.
  await client.cancelQueries({ queryKey: connectionsQuery.queryKey });
  client.setQueryData(
    connectionsQuery.queryKey,
    (had) => had && { ...had, connections: change(had.connections) },
  );
}
