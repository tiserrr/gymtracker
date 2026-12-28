// A small stand-in for someone's AI agent: a program on this computer that registers itself, sends
// the browser to GymTracker, waits for the answer on a port of its own and swaps the code for
// tokens. It uses the public addresses only, as a real agent would.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, test } from "@playwright/test";

const OAUTH = "/api/v1/oauth";

export interface Tokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

export interface Agent {
  /** The address the agent opens in the person's browser: a new request each time. */
  address: string;
  /** What came back to the agent, once it did. */
  answer: Promise<URLSearchParams>;
  /** Swap the code for tokens. */
  exchange: (code: string) => Promise<Response>;
  /** Say hello to the MCP server, with a token or without. */
  hello: (token?: string) => Promise<Response>;
  close: () => void;
}

/** `website`: the answer goes there instead of to this computer. Nobody follows it in a test. */
export async function startAgent(
  name = "Training helper",
  scope?: string,
  website?: string,
): Promise<Agent> {
  const site = test.info().project.use.baseURL!;
  let arrived!: (answer: URLSearchParams) => void;
  const answer = new Promise<URLSearchParams>((resolve) => (arrived = resolve));
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><title>Agent</title><h1>Back at the agent</h1>");
    if (url.pathname === "/callback") arrived(url.searchParams);
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const callback =
    website ?? `http://localhost:${(server.address() as AddressInfo).port}/callback`;

  const registered = await fetch(`${site}${OAUTH}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Without the port, as Claude Code does: it is another one each time.
    body: JSON.stringify({ client_name: name, redirect_uris: [website ?? "http://localhost/callback"] }),
  });
  expect(registered.status, await registered.clone().text()).toBe(201);
  const { client_id } = (await registered.json()) as { client_id: string };

  const verifier = randomBytes(32).toString("base64url");
  const common = { client_id, redirect_uri: callback, resource: `${site}/mcp` };
  const query = new URLSearchParams({
    ...common,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "state-of-the-agent",
    ...(scope === undefined ? {} : { scope }),
  });
  return {
    address: `${OAUTH}/authorize?${query}`,
    answer,
    exchange: (code) =>
      fetch(`${site}${OAUTH}/token`, {
        method: "POST",
        body: new URLSearchParams({
          ...common,
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
        }),
      }),
    hello: (token) =>
      fetch(`${site}/mcp`, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name, version: "1" },
          },
        }),
      }),
    close: () => server.close(),
  };
}
