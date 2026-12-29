// A small stand-in for someone's AI agent: a program on this computer that registers itself, sends
// the browser to GymTracker, waits for the answer on a port of its own and swaps the code for
// tokens. It uses the public addresses only, as a real agent would.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, type Page, test } from "@playwright/test";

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
  /** Swap a refresh token for new tokens. */
  refresh: (token: string) => Promise<Response>;
  /** Say hello to the MCP server, with a token or without. */
  hello: (token?: string) => Promise<Response>;
  /** Use one of the server's tools: what it answered, or the status when it was not let in. */
  use: (token: string, tool: string, given?: object) => Promise<Used>;
  close: () => void;
}

export interface Used {
  status: number;
  failed?: boolean;
  /** The tool's answer, or why it did not work. */
  text?: string;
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
  const ask = (token: string | undefined, method: string, params: object) =>
    fetch(`${site}/mcp`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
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
    refresh: (refresh_token) =>
      fetch(`${site}${OAUTH}/token`, {
        method: "POST",
        body: new URLSearchParams({
          client_id,
          resource: `${site}/mcp`,
          grant_type: "refresh_token",
          refresh_token,
        }),
      }),
    hello: (token) =>
      ask(token, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name, version: "1" },
      }),
    use: async (token, tool, given = {}) => {
      const response = await ask(token, "tools/call", { name: tool, arguments: given });
      if (!response.ok) return { status: response.status };
      const { result } = (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      };
      const text = result.content.map((part) => part.text).join("");
      return { status: 200, failed: result.isError ?? false, text };
    },
    close: () => server.close(),
  };
}

/** Lets an agent in with everything it asks for; returns it with its tokens. */
export async function connect(page: Page, name: string) {
  const agent = await startAgent(name);
  await page.goto(agent.address);
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await page.waitForTimeout(800); // Allow counts once the question has been in view (`useInView`)
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const code = (await agent.answer).get("code")!;
  const tokens = (await (await agent.exchange(code)).json()) as Tokens;
  return { agent, tokens, use: agent.use.bind(null, tokens.access_token) };
}

/** Uses a tool that must work, and gives its answer. */
export async function done<T>(asked: Promise<Used>): Promise<T> {
  const { failed, status, text } = await asked;
  expect(failed, `${status} ${text}`).toBe(false);
  return JSON.parse(text!) as T;
}
