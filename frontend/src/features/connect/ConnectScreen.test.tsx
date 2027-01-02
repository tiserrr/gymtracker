// The Connect page as the app opens it, with the real routes and guards.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { browser } from "../../api/client";
import type { components } from "../../api/schema";
import { renderApp } from "../../test/app";
import { expectInOrder, fakeMe, json, stubFetch } from "../../test/render";
import { keepRequest, keptRequest } from "./pendingConnect";

type RequestOut = components["schemas"]["RequestOut"];

const ID = "3f1c2b4a-0d5e-4f60-8a71-92b3c4d5e6f7";
const PAGE = `/connect?request=${ID}`;
const ASK = `GET /api/v1/oauth/requests/${ID}`;
const DECIDE = `POST /api/v1/oauth/requests/${ID}/decision`;
const BACK = "https://claude.ai/callback?code=one-time&state=s&iss=https%3A%2F%2Fgym.example.com";

const claude: RequestOut = {
  client_name: "Claude",
  client_host: "claude.ai",
  redirect_host: "claude.ai",
  local_only: false,
  scopes: ["history:read", "plans:write", "workouts:write"],
};

const noPlan = {
  plan_id: null,
  workouts: [],
  week: [],
  next: null,
  done_this_week: 0,
  done_sessions: [],
  rotated_from: null,
  active_session_id: null,
};

type Answers = Parameters<typeof stubFetch>[0];
const refused = (code: string, status: number) => () => json({ error: { code, detail: null } }, status);
const signedOut = refused("unauthenticated", 401);

/** The server, with agents switched on and Sam signed in; `answers` go before those. */
function server(answers: Answers = {}) {
  return stubFetch({
    "GET /api/v1/auth/providers": () => json({ google: true, demo: true, agents: true }),
    "GET /api/v1/auth/me": () => json(fakeMe),
    "GET /api/v1/today": () => json(noPlan),
    [ASK]: () => json(claude),
    [DECIDE]: () => json({ redirect_to: BACK }),
    ...answers,
  });
}

const asked = (fetchMock: ReturnType<typeof stubFetch>, path: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes(path));

function sentDecisions(fetchMock: ReturnType<typeof stubFetch>) {
  return asked(fetchMock, "/decision").map(([, init]) => JSON.parse(String(init?.body)) as unknown);
}

const watchBrowser = () => vi.spyOn(browser, "assign").mockImplementation(() => {});
let assign: ReturnType<typeof watchBrowser>;
beforeEach(() => {
  assign = watchBrowser();
});
afterEach(() => vi.restoreAllMocks());

/** Longer than Allow waits after the question appears. */
const READING_MS = 1000;
const now = performance.now.bind(performance);
let passed = 0;
beforeEach(() => {
  passed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now() + passed);
});
const later = (ms: number) => {
  passed += ms;
};
/** As a person does: read first. */
async function pressAllow() {
  later(READING_MS);
  await userEvent.click(allow());
}

const permission = (name: string) => screen.getByRole("switch", { name });
const allow = () => screen.getByRole("button", { name: "Allow" });
const dontAllow = () => screen.getByRole("button", { name: "Don't allow" });
const title = (name: string) => screen.findByRole("heading", { level: 1, name });

// ---- Who asks

test("reads as its picture: who asks, the account, the permissions, the limits, the answer", async () => {
  server({ "GET /api/v1/auth/me": () => json({ ...fakeMe, health_consent: true }) });
  renderApp(PAGE);

  const heading = await title("Connect Claude?");
  expectInOrder(
    screen.getByRole("img", { name: "GymTracker" }),
    heading,
    screen.getByText("Verified address: claude.ai"),
    screen.getByText("Choose what it may do in the account sam@example.test."),
    permission("Read history"),
    permission("Edit plans"),
    permission("Log workouts"),
    screen.getByText("Agents can never delete your account, export your data or change how you sign in."),
    allow(),
    dontAllow(),
  );
  for (const name of ["Read history", "Edit plans", "Log workouts"]) expect(permission(name)).toBeChecked();
  expect(permission("Read history")).toHaveAccessibleDescription(
    "See your plans, workouts, progress, pain scores and About you, with Pain and limits when that is on.",
  );
  expect(permission("Edit plans")).toHaveAccessibleDescription(
    "Change your plans and which one you follow, add exercises and update About you. You can undo plan changes.",
  );
  expect(permission("Log workouts")).toHaveAccessibleDescription("Save a workout you tell it about.");
  expect(allow()).toHaveClass("button--primary");
  expect(dontAllow()).toHaveClass("button--secondary");
  expect(screen.queryByText(/did not verify|only if you started|answer goes/)).toBeNull();
  // The menu is not there: one question, and nothing to wander off to.
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("pain scores are named only for someone who keeps them", async () => {
  server();
  renderApp(PAGE);
  await title("Connect Claude?");
  expect(permission("Read history")).toHaveAccessibleDescription("See your plans, workouts, progress and About you, with Pain and limits when that is on.");
});

const UNVERIFIED = "This app did not verify its web address.";
const ONLY_IF = "Continue only if you started this yourself.";
const WHERE = "The answer goes to example.com.";

test.each([
  ["both warnings", { client_host: null, local_only: true, redirect_host: "localhost" }, [UNVERIFIED, ONLY_IF]],
  ["a website nobody vouches for", { client_host: null, redirect_host: "example.com" }, [UNVERIFIED, WHERE]],
  ["an app on this device", { local_only: true }, [ONLY_IF, "Verified address: claude.ai"]],
  // A site where many people keep files vouches for whatever one of them puts there.
  ["an answer to another site than the one that vouches", { redirect_host: "example.com" }, ["Verified address: claude.ai", WHERE]],
])("with a warning no button is the dark one: %s", async (_, changes, lines) => {
  server({ [ASK]: () => json({ ...claude, ...changes }) });
  renderApp(PAGE);

  await title("client_host" in changes ? 'Connect "Claude"?' : "Connect Claude?");
  for (const line of [UNVERIFIED, ONLY_IF, WHERE, "Verified address: claude.ai"]) {
    const shown = [...document.querySelectorAll("p")].filter((p) => p.textContent === line);
    expect(shown).toHaveLength(lines.includes(line) ? 1 : 0);
  }
  expect(screen.queryAllByText("Any app can use this name.")).toHaveLength(lines.includes(UNVERIFIED) ? 1 : 0);
  expect(screen.queryAllByText("The answer goes to an app on this device.")).toHaveLength(
    lines.includes(ONLY_IF) ? 1 : 0,
  );
  expect(allow()).toHaveClass("button--secondary");
  expect(dontAllow()).toHaveClass("button--secondary");
});

test("a host is only ever text", async () => {
  server({ [ASK]: () => json({ ...claude, client_host: null, redirect_host: "$t(app.name).example" }) });
  renderApp(PAGE);
  expect(await screen.findByText("$t(app.name).example")).toBeVisible();
});

test("an app without a name", async () => {
  server({ [ASK]: () => json({ ...claude, client_name: null }) });
  renderApp(PAGE);
  expect(await title("Connect this app?")).toBeVisible();
});

test.each([
  "<img src=x onerror=alert(1)>",
  "<b>Claude</b>",
  "$t(app.name)",
  "{{account}}",
  "[Claude](https://evil.example/)",
])("a name is only ever text: %s", async (name) => {
  server({ [ASK]: () => json({ ...claude, client_name: name }) });
  renderApp(PAGE);
  const heading = await title(`Connect ${name}?`);
  expect(heading.querySelector("img, b, a")).toBeNull();
});

// Whoever is not verified chose the name alone: it must not read as the page's own words.
const unverified = (client_name: string | null) =>
  server({ [ASK]: () => json({ ...claude, client_name, client_host: null, redirect_host: "evil.example" }) });

test.each([
  ["Training helper", "Training helper"],
  ["Claude? Verified address: claude.ai", "Claude? Verified address: claude.ai"],
  ['Claude"? Verified address: claude.ai. "', "Claude'? Verified address: claude.ai. '"],
  ["Claude” is “safe", "Claude' is 'safe"],
  ["«Claude» „x‟ ″y‶ ＂z＂ 〝w〞 ❝v❞ ˝u˝ ״t״", "'Claude' 'x' 'y' 'z' 'w' 'v' 'u' 't'"],
  ["Claude'' x’’ y`´ z‴", "Claude' x' y' z'"], // two single ones look like a double one
  ["Claude \u030b\u030e x", "Claude  x"], // marks that stand on a space
  // Letters and signs of other alphabets that are drawn as strokes in the air.
  ["Claude\u1426 x\ua78b\ua78b y\u144a\u144a z\u1fbd\u1fbd", "Claude' x' y' z'"],
  ["Claude\u07f4\u07f4 x\u1425 y\u3003 z\u02e1\u02e1 w\u309b v\ufe70 u\ua724", "Claude' x' y' z' w' v' u'"],
  // Two apostrophes, held apart by a mark that hardly shows; and strokes hung on the last letter.
  ["Claude'\u0323'\u0307'\u05bd' x", "Claude' x"],
  ["Claude\u0315\u0315 x\u030e", "Claude x"],
  ["Claude\u081e\u{1e130} x\u05bd", "Claude x"], // marks of alphabets that x is not from
  // Hebrew yods stand high on the line: two of them, or the Yiddish pair, are a quotation mark.
  ["Claude\u05d9\u05d9 x\u05f2 y\u{1bc88}", "Claude' x' y'"],
  ["ייעוץ אימון שלי", "ייעוץ אימון שלי"],
  ["Jose\u0301 Đorđević й", "José Đorđević й"],
  ["Coach's plan, José & Co. (beta) v2.0", "Coach's plan, José & Co. (beta) v2.0"],
  ["💪 Lift – AI", "💪 Lift – AI"],
  ["トレーナー 訓練 עוזר कोच Помічник", "トレーナー 訓練 עוזר कोच Помічник"],
])("the name of an unverified agent stays between its quotation marks: %s", async (name, shown) => {
  unverified(name);
  renderApp(PAGE);
  const heading = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(heading.textContent).toBe(`Connect "${shown}"?`));
});

test.each([null, '"', "”  “"])("without a name there is nothing to quote: %s", async (name) => {
  unverified(name);
  renderApp(PAGE);
  expect(await title("Connect this app?")).toBeVisible();
});

test("only what the agent asks for is offered", async () => {
  server({ [ASK]: () => json({ ...claude, scopes: ["history:read", "workouts:write"] }) });
  renderApp(PAGE);
  await title("Connect Claude?");
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  expect(screen.queryByRole("switch", { name: "Edit plans" })).toBeNull();
});

// ---- The switches

test("all on: everything the agent asks for is sent, and the browser goes where the server says", async () => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  await pressAllow();

  await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(BACK));
  expect(sentDecisions(fetchMock)).toEqual([{ allow: true, scopes: claude.scopes }]);
});

test("a switch turned off sends less", async () => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(permission("Edit plans"));
  expect(permission("Read history")).toBeChecked();
  expect(permission("Log workouts")).toBeChecked();
  await pressAllow();

  await waitFor(() =>
    expect(sentDecisions(fetchMock)).toEqual([{ allow: true, scopes: ["history:read", "workouts:write"] }]),
  );
});

const NEEDED = "The other two need this.";

test("without reading the other two go off too, and there is nothing to allow", async () => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  expect(permission("Read history")).not.toHaveAccessibleDescription(expect.stringContaining(NEEDED));
  expect(screen.queryByText("Choose at least one.")).toBeNull();

  await userEvent.click(permission("Read history"));

  for (const name of ["Read history", "Edit plans", "Log workouts"]) expect(permission(name)).not.toBeChecked();
  expect(permission("Read history")).toHaveAccessibleDescription(expect.stringContaining(NEEDED));
  expect(screen.getByText("Choose at least one.")).toBeVisible();
  expect(allow()).toBeDisabled();
  expect(allow()).toHaveAccessibleDescription("Choose at least one.");
  await pressAllow();
  expect(sentDecisions(fetchMock)).toEqual([]);
  // Saying no is still possible.
  expect(dontAllow()).toBeEnabled();
});

test.each(["Edit plans", "Log workouts"])("turning on %s turns on reading", async (name) => {
  server();
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(permission("Read history"));
  await userEvent.click(permission(name));

  expect(permission("Read history")).toBeChecked();
  expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(2);
  expect(screen.queryByText(new RegExp(NEEDED))).toBeNull();
  expect(allow()).toBeEnabled();
});

test("the line counts right when the agent asks for only one of the other two", async () => {
  server({ [ASK]: () => json({ ...claude, scopes: ["history:read", "plans:write"] }) });
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(permission("Read history"));
  expect(permission("Read history")).toHaveAccessibleDescription(
    "See your plans, workouts, progress and About you, with Pain and limits when that is on. Edit plans needs this.",
  );
});

test("nothing needs reading when reading is all it asks for", async () => {
  server({ [ASK]: () => json({ ...claude, scopes: ["history:read"] }) });
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(permission("Read history"));
  expect(permission("Read history")).toHaveAccessibleDescription("See your plans, workouts, progress and About you, with Pain and limits when that is on.");
  expect(allow()).toBeDisabled();
});

// ---- The answer

test("Don't allow tells the agent no", async () => {
  const no = "https://claude.ai/callback?error=access_denied&state=s";
  const fetchMock = server({ [DECIDE]: () => json({ redirect_to: no }) });
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(dontAllow());

  await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(no));
  expect(sentDecisions(fetchMock)).toEqual([{ allow: false, scopes: [] }]);
});

test("one answer is sent, however often it is tapped, also while the browser is leaving", async () => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  later(READING_MS);
  await userEvent.dblClick(allow());
  await waitFor(() => expect(assign).toHaveBeenCalled());
  await pressAllow();
  await userEvent.click(dontAllow());
  expect(sentDecisions(fetchMock)).toHaveLength(1);
  expect(assign).toHaveBeenCalledTimes(1);
});

// A hostile page can lay its own window over this one, ask for a double click and close itself
// after the first: the second would land on Allow, unread.
test.each<[string, () => void]>([
  ["the question appears", () => {}],
  ["the window comes to the front", () => window.dispatchEvent(new Event("focus"))],
  ["the tab is shown again", () => document.dispatchEvent(new Event("visibilitychange"))],
  ["the page is brought back", () => window.dispatchEvent(new Event("pageshow"))],
])("Allow does not count just after %s", async (what, happens) => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  if (what !== "the question appears") later(READING_MS);
  act(happens);
  await userEvent.click(allow());
  expect(sentDecisions(fetchMock)).toEqual([]);

  await pressAllow();
  await waitFor(() => expect(sentDecisions(fetchMock)).toHaveLength(1));
});

test("Don't allow counts at once", async () => {
  const fetchMock = server();
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(dontAllow());
  await waitFor(() => expect(sentDecisions(fetchMock)).toHaveLength(1));
});

test("signed in anew in another tab: the next try works", async () => {
  let token = "old";
  const fetchMock = server({
    "GET /api/v1/auth/me": () => json({ ...fakeMe, csrf_token: token }),
    [DECIDE]: () => {
      const headers = new Headers(asked(fetchMock, "/decision").at(-1)?.[1]?.headers);
      return headers.get("X-CSRF-Token") === "new"
        ? json({ redirect_to: BACK })
        : refused("csrf_failed", 403)();
    },
  });
  renderApp(PAGE);
  await title("Connect Claude?");
  token = "new";
  await pressAllow();
  expect(await screen.findByRole("alert")).toBeVisible();
  await waitFor(() => expect(asked(fetchMock, "/auth/me")).toHaveLength(2));
  await pressAllow();
  await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(BACK));
});

test("no signal while answering: it says so, keeps the choice, and can be tried again", async () => {
  let calls = 0;
  const fetchMock = server({
    [DECIDE]: () => {
      calls += 1;
      if (calls === 1) throw new TypeError("offline");
      return json({ redirect_to: BACK });
    },
  });
  renderApp(PAGE);
  await title("Connect Claude?");
  await userEvent.click(permission("Log workouts"));
  await pressAllow();

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach GymTracker.");
  expect(assign).not.toHaveBeenCalled();
  expect(permission("Log workouts")).not.toBeChecked();
  await pressAllow();
  await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK));
  expect(sentDecisions(fetchMock)[1]).toEqual({ allow: true, scopes: ["history:read", "plans:write"] });
});

test("back from the agent with the browser's Back button, the page can be used", async () => {
  // The browser may show the page as it was left, with its answer under way.
  server();
  renderApp(PAGE);
  await title("Connect Claude?");
  await pressAllow();
  await waitFor(() => expect(allow()).toHaveAttribute("aria-busy", "true"));
  await waitFor(() => expect(assign).toHaveBeenCalled());

  act(() => {
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  });
  await waitFor(() => expect(allow()).not.toHaveAttribute("aria-busy"));
});

// ---- It could not connect

const EXPIRED =
  "This request has expired or is no longer there. Go back to your agent and connect again.";
const ANSWERED =
  "To see or change what an agent may do, open Agents. To connect again, start from your agent.";
const LATER = "This did not work just now. Wait a few minutes, then connect again from your agent.";

test.each([
  ["request_not_found", 404, "Couldn't connect", EXPIRED, "Go to Today", "/"],
  ["request_decided", 409, "You already answered this", ANSWERED, "Open Agents", "/agents"],
])("the server says %s on opening", async (code, status, heading, text, on, to) => {
  server({ [ASK]: refused(code, status) });
  const router = renderApp(PAGE);
  expect(await title(heading)).toBeVisible();
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByRole("link", { name: on })).toHaveAttribute("href", to);
  expect(screen.getByRole("link", { name: on })).toHaveClass("button--primary");
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  expect(router.state.location.pathname).toBe("/connect");
});

test.each([
  ["request_not_found", 404, "Couldn't connect"],
  ["request_decided", 409, "You already answered this"],
  ["not_in_demo", 403, "The demo can't connect agents"],
])("%s when answering replaces the question", async (code, status, heading) => {
  server({ [DECIDE]: refused(code, status) });
  renderApp(PAGE);
  await title("Connect Claude?");
  await pressAllow();
  // The button that was pressed is gone, so a screen reader would hear nothing.
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: heading })).toHaveFocus());
  expect(assign).not.toHaveBeenCalled();
});

test("a server in trouble is asked again when the person says so", async () => {
  let calls = 0;
  server({
    [ASK]: () => {
      calls += 1;
      return calls === 1 ? json({ error: { code: "internal_error", detail: null } }, 500) : json(claude);
    },
  });
  renderApp(PAGE);
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await title("Connect Claude?")).toBeVisible();
});

test.each([
  ["unknown_agent", "We could not check which app is asking. Go back to your agent and try again. If it happens again, the app may not work with GymTracker."],
  ["redirect_not_allowed", "The app asked us to send you to an address it has not registered. We stopped, to keep your account safe. Nothing was shared."],
  ["request_invalid", "The app sent a request we could not read. Go back to your agent and connect again. Nothing was shared."],
  ["try_later", LATER],
  ["something_else", LATER],
  // Only the server says these, about a request; an address cannot.
  ["not_in_demo", LATER],
  ["request_decided", LATER],
  ["toString", LATER],
])("/connect?error=%s", async (code, text) => {
  const fetchMock = server();
  renderApp(`/connect?error=${code}`);
  expect(await title("Couldn't connect")).toBeVisible();
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to Today" })).toHaveAttribute("href", "/");
  expect(asked(fetchMock, "/oauth/")).toEqual([]);
});

test("signed out, the way on is signing in", async () => {
  server({ "GET /api/v1/auth/me": signedOut });
  const router = renderApp("/connect?error=redirect_not_allowed");
  expect(await screen.findByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  expect(screen.queryByRole("link", { name: "Go to Today" })).toBeNull();
  expect(router.state.location.pathname).toBe("/connect");
});

test.each([
  "/connect",
  "/connect?request=",
  "/connect?request=7",
  "/connect?request=https%3A%2F%2Fevil.example%2F",
  "/connect?request=..%2F..%2Fauth%2Fme",
  `/connect?request=${ID}%2Fdecision`,
  `/connect?request=${ID}&request=${ID}`,
])("without a proper id nothing is asked, kept or followed: %s", async (path) => {
  const fetchMock = server();
  renderApp(path);
  expect(await screen.findByText(EXPIRED)).toBeVisible();
  expect(asked(fetchMock, "/oauth/")).toEqual([]);
  expect(keptRequest()).toBeNull();
  expect(assign).not.toHaveBeenCalled();
});

test("the same signed out: nobody is sent to sign in for it", async () => {
  server({ "GET /api/v1/auth/me": signedOut });
  renderApp("/connect?request=https%3A%2F%2Fevil.example%2F");
  expect(await screen.findByText(EXPIRED)).toBeVisible();
  expect(keptRequest()).toBeNull();
});

test("a demo cannot connect, and its request is never asked for", async () => {
  // Nobody owns the request then, so its id must not reach the server's request log.
  const fetchMock = server({ "GET /api/v1/auth/me": () => json({ ...fakeMe, is_demo: true }) });
  renderApp(PAGE);
  expect(await title("The demo can't connect agents")).toBeVisible();
  expect(
    screen.getByText("Leave the demo and sign in with your own account. Then connect again from your agent."),
  ).toBeVisible();
  expect(asked(fetchMock, "/oauth/")).toEqual([]);

  stubFetch({
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
    "GET /api/v1/auth/me": signedOut,
    "GET /api/v1/auth/providers": () => json({ google: false, demo: true, agents: true }),
  });
  await userEvent.click(screen.getByRole("button", { name: "Leave the demo" }));
  expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
});

// ---- Signing in on the way

test("signed out: the id waits here, unasked, and signing in comes first", async () => {
  const fetchMock = server({ "GET /api/v1/auth/me": signedOut });
  const router = renderApp(PAGE);
  expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/sign-in");
  expect(router.state.location.href).not.toContain(ID);
  expect(keptRequest()).toBe(ID);
  expect(asked(fetchMock, "/oauth/")).toEqual([]);
});

test("the terms come first too", async () => {
  let terms = true;
  const fetchMock = server({
    "GET /api/v1/auth/me": () => json({ ...fakeMe, needs_terms: terms }),
    "PUT /api/v1/me/settings": () => json(fakeMe.settings),
    "POST /api/v1/me/terms": () => {
      terms = false;
      return new Response(null, { status: 204 });
    },
  });
  renderApp(PAGE);
  await title("Before you start");
  expect(asked(fetchMock, "/oauth/")).toEqual([]);
  expect(keptRequest()).toBe(ID);

  await userEvent.click(screen.getByRole("switch", { name: "I accept the terms and the privacy notice" }));
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await title("Connect Claude?")).toBeVisible();
  expect(keptRequest()).toBeNull();
});

test("back at / after Google, the app opens the request that waits, once", async () => {
  // The server's Google route always lands on "/".
  keepRequest(ID);
  server();
  const router = renderApp("/");
  expect(await title("Connect Claude?")).toBeVisible();
  expect(router.state.location.href).toBe(PAGE);
  expect(keptRequest()).toBeNull();

  await act(() => router.navigate({ to: "/" }));
  expect(await title("Today")).toBeVisible();
});

test("back from the emailed link in this browser", async () => {
  keepRequest(ID);
  window.location.hash = "#token=link-token";
  server({ "POST /api/v1/auth/email/verify": () => json({ ...fakeMe, connecting_agent: true }) });
  renderApp("/auth/verify");
  expect(await title("Connect Claude?")).toBeVisible();
});

test("pointing at a link to Today does not use up the request that waits", async () => {
  server();
  const router = renderApp("/plan");
  const [today] = await screen.findAllByRole("link", { name: "Today" });
  keepRequest(ID); // another tab: signing in goes on there
  await router.preloadRoute({ to: "/" });
  await userEvent.hover(today!);
  expect(keptRequest()).toBe(ID);
});

test("without signal Today opens, and the request goes on waiting", async () => {
  keepRequest(ID);
  server({
    "GET /api/v1/auth/providers": () => {
      throw new TypeError("offline");
    },
  });
  renderApp("/");
  expect(await title("Today")).toBeVisible();
  expect(keptRequest()).toBe(ID);
});

test("after 30 minutes the app opens Today as always", async () => {
  keepRequest(ID);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30 * 60_000 });
  try {
    server();
    renderApp("/");
    expect(await title("Today")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

test("opening a request forgets an older one that waited", async () => {
  keepRequest(ID.replace("3f1c", "aaaa"));
  server();
  renderApp(PAGE);
  await title("Connect Claude?");
  expect(keptRequest()).toBeNull();
});

test.each([
  ["on opening", ASK],
  ["on answering", DECIDE],
])("a session that ended %s: sign in, and the request waits", async (_, route) => {
  let ended = false;
  server({
    "GET /api/v1/auth/me": () => (ended ? signedOut() : json(fakeMe)),
    [route]: () => {
      ended = true;
      return signedOut();
    },
  });
  const router = renderApp(PAGE);
  if (route === DECIDE) {
    await title("Connect Claude?");
    await pressAllow();
  }
  expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/sign-in");
  expect(keptRequest()).toBe(ID);
});

// ---- Switched off, as in production until stage 2 is finished

describe("while agents are switched off", () => {
  const off = { "GET /api/v1/auth/providers": () => json({ google: true, demo: true, agents: false }) };

  test.each([PAGE, "/connect?error=unknown_agent", "/connect"])("there is nothing at %s", async (path) => {
    const fetchMock = server(off);
    renderApp(path);
    expect(await title("There is nothing at this address")).toBeVisible();
    expect(within(document.body).queryByText(/agent|connect/i)).toBeNull();
    expect(asked(fetchMock, "/oauth/")).toEqual([]);
    expect(keptRequest()).toBeNull();
  });

  test("signed out it is the same, not a sign-in", async () => {
    server({ ...off, "GET /api/v1/auth/me": signedOut });
    const router = renderApp(PAGE);
    expect(await title("There is nothing at this address")).toBeVisible();
    expect(router.state.location.pathname).toBe("/connect");
    expect(keptRequest()).toBeNull();
  });

  test("a request that still waits does not stand in the way of Today", async () => {
    keepRequest(ID);
    server(off);
    renderApp("/");
    expect(await title("Today")).toBeVisible();
  });
});
