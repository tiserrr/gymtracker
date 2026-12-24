import { QueryClient } from "@tanstack/react-query";

import { fakeMe, json } from "../test/render";
import { api, ApiErrorClass, browser, ME_KEY, NETWORK_ERROR, setQueryClient } from "./client";

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  setQueryClient(queryClient);
  queryClient.setQueryData(ME_KEY, fakeMe);
});

function stubResponse(response: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof stubResponse>): Headers {
  const init = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return init[1].headers as Headers;
}

test("a GET carries no CSRF token", async () => {
  const fetchMock = stubResponse(json({ ok: true }));
  await api("/api/v1/today");

  expect(sentHeaders(fetchMock).has("X-CSRF-Token")).toBe(false);
});

test("every other method carries the CSRF token from Me, and JSON goes as JSON", async () => {
  const fetchMock = stubResponse(json({ accepted_ids: [], rejected: [], sessions: [] }));
  await api("/api/v1/sync", { method: "POST", json: { sets: [] } });

  const headers = sentHeaders(fetchMock);
  expect(headers.get("X-CSRF-Token")).toBe("csrf-test-token");
  expect(headers.get("Content-Type")).toBe("application/json");
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(init.body).toBe('{"sets":[]}');
  expect(init.credentials).toBe("same-origin");
});

test("the API's error envelope becomes an ApiErrorClass with its code", async () => {
  stubResponse(
    json({ error: { code: "plan_changed", detail: { current_revision_id: "r2" } } }, 409),
  );

  const error = await api("/api/v1/plans/p", { method: "PATCH" }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiErrorClass);
  expect(error).toMatchObject({
    code: "plan_changed",
    status: 409,
    detail: { current_revision_id: "r2" },
  });
});

test("an answer that is not our envelope is http_error", async () => {
  stubResponse(new Response("<html>Bad gateway</html>", { status: 502 }));

  await expect(api("/api/v1/today")).rejects.toMatchObject({ code: "http_error", status: 502 });
});

test("no answer at all is a network error", async () => {
  stubResponse(new TypeError("Failed to fetch"));

  await expect(api("/api/v1/today")).rejects.toMatchObject({ code: NETWORK_ERROR, status: 0 });
});

test("a 401 forgets Me and goes to sign-in", async () => {
  const assign = vi.spyOn(browser, "assign").mockImplementation(() => {});
  stubResponse(json({ error: { code: "unauthenticated", detail: null } }, 401));

  await expect(api("/api/v1/today")).rejects.toMatchObject({ status: 401 });
  expect(assign).toHaveBeenCalledWith("/sign-in");
  expect(queryClient.getQueryData(ME_KEY)).toBeNull();
  assign.mockRestore();
});

test("a 401 the caller expects does not redirect", async () => {
  const assign = vi.spyOn(browser, "assign").mockImplementation(() => {});
  stubResponse(json({ error: { code: "unauthenticated", detail: null } }, 401));

  await expect(api("/api/v1/auth/me", { allowUnauthenticated: true })).rejects.toMatchObject({
    status: 401,
  });
  expect(assign).not.toHaveBeenCalled();
  assign.mockRestore();
});

test("204 has no body", async () => {
  stubResponse(new Response(null, { status: 204 }));
  await expect(api("/api/v1/sessions/x", { method: "DELETE" })).resolves.toBeUndefined();
});

test("a remembered Me without a CSRF token is fetched again before a write", async () => {
  queryClient.setQueryData(ME_KEY, { ...fakeMe, csrf_token: "" });
  const fetchMock = vi.fn(async (path: string) =>
    path === "/api/v1/auth/me" ? json(fakeMe) : json({ accepted_ids: [], rejected: [], sessions: [] }),
  );
  vi.stubGlobal("fetch", fetchMock);

  await api("/api/v1/sync", { method: "POST", json: { sets: [] } });

  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/v1/auth/me", "/api/v1/sync"]);
  const init = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
  expect((init[1].headers as Headers).get("X-CSRF-Token")).toBe("csrf-test-token");
});

test.each([
  ["40", 40_000],
  ["Wed, 21 Oct 2026 07:28:00 GMT", null], // the date form: our API never sends it
  [null, null],
])("Retry-After %s is kept on the error", async (header, expected) => {
  const headers = new Headers(header === null ? {} : { "Retry-After": header });
  const body = JSON.stringify({ error: { code: "rate_limited", detail: null } });
  stubResponse(new Response(body, { status: 429, headers }));

  const error = await api("/api/v1/today").catch((e: unknown) => e);

  expect(error).toMatchObject({ code: "rate_limited", status: 429, retryAfterMs: expected });
});
